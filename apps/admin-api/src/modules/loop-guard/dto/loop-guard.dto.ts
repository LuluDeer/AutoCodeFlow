import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

/** W17-3：回环防护配置（GET / PUT /loop-guard/config 的响应体）。 */
export class LoopGuardConfigDto {
  @ApiProperty({
    description: "统计窗口时长（毫秒，默认 60000）",
    example: 60000,
  })
  windowMs: number;

  @ApiProperty({ description: "窗口内最大回合数（默认 6）", example: 6 })
  maxTurns: number;

  @ApiProperty({
    description: "超过窗口后的冷却时长（毫秒，默认 300000）",
    example: 300000,
  })
  cooldownMs: number;
}

/** W17-3：PUT /loop-guard/config 请求体（字段范围与 loop-guard.config.ts 同口径）。 */
export class UpdateLoopGuardConfigDto {
  @ApiProperty({
    description: "统计窗口时长（毫秒）",
    example: 60000,
    minimum: 1_000,
    maximum: 86_400_000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1_000)
  @Max(86_400_000)
  windowMs: number;

  @ApiProperty({
    description: "窗口内最大回合数",
    example: 6,
    minimum: 1,
    maximum: 10_000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  maxTurns: number;

  @ApiProperty({
    description: "超过窗口后的冷却时长（毫秒）",
    example: 300000,
    minimum: 0,
    maximum: 86_400_000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(86_400_000)
  cooldownMs: number;
}

/** W17-3：GET /loop-guard/violations 查询参数。 */
export class ListLoopGuardViolationsQueryDto {
  @ApiPropertyOptional({ description: "页码（默认 1）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ description: "每页条数（默认 20）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}

/** W17-3：一条 loop_guard.suppressed 审计命中的脱敏视图。 */
export class LoopGuardViolationDto {
  @ApiProperty({ description: "审计行 id" })
  id: number;

  @ApiProperty({ description: "作用域：A2A 或自动化" })
  scope: string;

  @ApiProperty({ description: "pairKey 的 sha256 哈希" })
  pairKeyHash: string;

  @ApiPropertyOptional({
    description: "拒绝原因（cooldown / window）",
    nullable: true,
  })
  reason: string | null;

  @ApiProperty({ description: "命中时间（ISO 8601）" })
  at: string;

  @ApiProperty({ description: "审计写入时间（ISO 8601）" })
  createdAt: string;

  @ApiPropertyOptional({ description: "操作者用户 id（可空）", nullable: true })
  userId: number | null;

  @ApiPropertyOptional({ description: "操作者用户名（可空）", nullable: true })
  username: string | null;
}

/** W17-3：GET /loop-guard/violations 的分页响应信封。 */
export class LoopGuardViolationListDto {
  @ApiProperty({ description: "命中记录", type: [LoopGuardViolationDto] })
  items: LoopGuardViolationDto[];

  @ApiProperty({ description: "总条数" })
  total: number;

  @ApiProperty({ description: "页码" })
  page: number;

  @ApiProperty({ description: "每页条数" })
  pageSize: number;

  @ApiProperty({ description: "总页数" })
  totalPages: number;
}
