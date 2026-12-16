import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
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
 * role / task 域内容长度上限（任务书 §2：≤4000）。
 *
 * 与 private 域历史上限 8000 刻意不同：两域共用同一个 `content` 列，但契约分别
 * 冻结，故常量分开，避免「顺手把 private 也改成 4000」造成既有用例回归。
 */
export const MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH = 4000;

/** role 域敏感级值域：sensitive 在岗位共享面禁止（任务书 §2：sensitive → 400）。 */
export const ROLE_MEMORY_SENSITIVITIES: readonly MemorySensitivity[] = [
  "public",
  "internal",
];

/** task 域 TTL 默认 7 天、上限 30 天（秒）；0 / 负数 / 非整数一律 400。 */
export const TASK_MEMORY_TTL_DEFAULT_SECONDS = 604800;
export const TASK_MEMORY_TTL_MAX_SECONDS = 2592000;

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
 * 岗位共享记忆写请求（POST /api/employees/:id/memories/role）。
 *
 * `sensitivity` 只接受 public/internal——sensitive 内容永不进入共享只读面；
 * 非法值由 class-validator 抛 VALIDATION_FAILED（400），service 层再兜一层。
 */
export class CreateRoleMemoryDto {
  @ApiProperty({
    maxLength: MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH,
    description: "记忆内容（服务端 trim 后非空）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH)
  content: string;

  @ApiProperty({
    enum: ROLE_MEMORY_SENSITIVITIES,
    description: "敏感级；sensitive 不允许写入 role 域",
  })
  @IsIn(ROLE_MEMORY_SENSITIVITIES as readonly string[])
  sensitivity: MemorySensitivity;
}

/**
 * 岗位共享记忆列表查询（GET /api/employees/:id/memories/role）。
 * 关键词过滤与分页约定同私人记忆，但授权模型是 ADMIN 或 active grant。
 */
export class ListRoleMemoriesQueryDto extends PageQueryDto {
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
 * 线程级任务记忆写请求（POST /api/employees/:id/memories/task）。
 *
 * `threadId` 是 body 字段而非路径参数：归属校验在 service（thread 必须属于该
 * employee 且 user_id = 当前 JWT 用户、principal_kind='user'），失败统一 404，
 * 不泄露线程归属差异。`ttlSeconds` 缺省 7 天、上限 30 天。
 */
export class CreateTaskMemoryDto {
  @ApiProperty({ format: "uuid", description: "写入线程 ID（必须是本人线程）" })
  @IsUUID()
  threadId: string;

  @ApiProperty({
    maxLength: MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH,
    description: "记忆内容（服务端 trim 后非空）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH)
  content: string;

  @ApiPropertyOptional({
    enum: MEMORY_SENSITIVITIES,
    default: "internal",
    description: "敏感级；非法枚举值 400",
  })
  @IsOptional()
  @IsIn(MEMORY_SENSITIVITIES as readonly string[])
  sensitivity?: MemorySensitivity;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: TASK_MEMORY_TTL_MAX_SECONDS,
    default: TASK_MEMORY_TTL_DEFAULT_SECONDS,
    description: "TTL 秒数（1..2592000，默认 604800）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TASK_MEMORY_TTL_MAX_SECONDS)
  ttlSeconds?: number;
}

/** 任务记忆列表查询：threadId 可选收窄，q 可选关键词，TTL 过期行 SQL 层剔除。 */
export class ListTaskMemoriesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "只看指定线程" })
  @IsOptional()
  @IsUUID()
  threadId?: string;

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

  /** 仅 task 域可能非 NULL；private / role / team 行为 NULL。 */
  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "task 域 TTL 到期时间（NULL 表示永不过期）",
  })
  ttlAt?: Date | null;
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
