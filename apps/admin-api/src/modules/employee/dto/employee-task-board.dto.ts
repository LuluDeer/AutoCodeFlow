import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { Allow, IsInt, IsOptional, Min } from "class-validator";

/**
 * 工作事实看板 v1（R358 切片 A）DTO。
 *
 * OpenAPI schema 类名固定为本文件的 `EmployeeTaskBoardItemDto` /
 * `EmployeeTaskBoardListDto` / `EmployeeTaskBoardQueryDto` /
 * `EmployeeTaskBoardUpsertRequestDto`，前端类型由 `components['schemas']`
 * 派生，禁止手写镜像。
 *
 * `state` 刻意用 `@Allow()` 放开 class-validator（不在这里做类型/长度判定）：
 * 非 object / 超 64 KiB 必须返回稳定码 `TASK_BOARD_INVALID_STATE`（契约 §2.1），
 * 而 `@IsObject()` 之类的管道校验会先把它变成通用的 `VALIDATION_FAILED`。
 * 校验收口在 `EmployeeTaskBoardService.normalizeState`（含 JSON 可序列化与
 * UTF-8 字节上限）。
 */

/** 工作事实行（列表/单条/写回执同一形状）。 */
export class EmployeeTaskBoardItemDto {
  @ApiProperty({ description: "工作事实 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "实体类型（≤64 字符，如 customer / order）" })
  entityType: string;

  @ApiProperty({ description: "实体 ID（≤128 字符，如 C-001）" })
  entityId: string;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "结构化事实快照（JSON object，≤64 KiB）",
  })
  state: Record<string, unknown>;

  @ApiProperty({ description: "乐观锁版本号（新建=1，每次更新 +1）" })
  version: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "最后更新人用户 ID；历史/系统行可为 null",
  })
  updatedByUserId: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "最后更新线程 ID（v1 手动写路径为 null）",
  })
  updatedByThread: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 工作事实列表信封：裸四键（data/total/page/pageSize）。 */
export class EmployeeTaskBoardListDto {
  @ApiProperty({ type: [EmployeeTaskBoardItemDto] })
  data: EmployeeTaskBoardItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 工作事实列表查询参数（§2.1：默认 20、上限 100）。 */
export class EmployeeTaskBoardQueryDto {
  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pageSize?: number = 20;
}

/**
 * 工作事实新建/更新请求体（PUT .../task-board/:entityType/:entityId）。
 *
 * `expectedVersion` 省略或 0 = 尝试新建（行已存在 ⇒ 409
 * `TASK_BOARD_ALREADY_EXISTS`）；≥1 = 条件更新（0 行 ⇒ 409
 * `TASK_BOARD_VERSION_CONFLICT`）。因此下界是 0 而不是 1。
 */
export class EmployeeTaskBoardUpsertRequestDto {
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "结构化事实快照（JSON object，≤64 KiB）",
  })
  @Allow()
  state: Record<string, unknown>;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      "乐观锁版本号：省略/0=新建；≥1=仅当当前 version 等于该值才更新",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
