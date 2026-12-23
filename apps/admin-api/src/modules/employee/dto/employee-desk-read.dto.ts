import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional } from "class-validator";

/**
 * 员工二期只读面 DTO（记忆人话面 + 会话产物回流）。
 *
 * 两个端点共用 desk 分页惯例：裸四键信封（data/total/page/pageSize），
 * 默认 pageSize=20、上限由 clampPageSize 钳到 100（与会话历史同口径）。
 */

/** 记忆域封闭值域（ADR-047 §2.4 四域，与 memory.scope CHECK 同源）。 */
export const EMPLOYEE_DESK_MEMORY_SCOPES = [
  "private",
  "team",
  "role",
  "task",
] as const;
export type EmployeeDeskMemoryScope =
  (typeof EMPLOYEE_DESK_MEMORY_SCOPES)[number];

/** GET /api/employee-desk/:employeeId/memories 查询参数。 */
export class EmployeeDeskMemoriesQueryDto {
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

  @ApiPropertyOptional({
    enum: [...EMPLOYEE_DESK_MEMORY_SCOPES],
    description:
      "按记忆域收窄（private=仅本人 / team=团队共享 / role=岗位共享 / task=本人线程任务记忆）；省略=本人可见四域聚合",
  })
  @IsOptional()
  @IsIn([...EMPLOYEE_DESK_MEMORY_SCOPES])
  scope?: EmployeeDeskMemoryScope;
}

/**
 * 记忆条目（人话可呈现投影）。
 *
 * 刻意不含 personaPrompt / ownerUserId / teamId / threadId 等系统面字段；
 * memory 行不可变且表无 updated_at 列，updatedAt 与 createdAt 同值下发，
 * 供客户端统一按「更新时间」呈现，不伪造变更时刻。
 */
export class EmployeeDeskMemoryItemDto {
  @ApiProperty({ description: "记忆条目 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({
    enum: [...EMPLOYEE_DESK_MEMORY_SCOPES],
    description: "记忆域",
  })
  scope: EmployeeDeskMemoryScope;

  @ApiProperty({ description: "记忆正文（人话文本）" })
  content: string;

  @ApiProperty({
    enum: ["public", "internal", "sensitive"],
    description: "敏感级",
  })
  sensitivity: string;

  @ApiProperty({ type: String, format: "date-time", description: "创建时间" })
  createdAt: Date;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "更新时间（记忆行不可变，与 createdAt 同值）",
  })
  updatedAt: Date;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "过期时间（仅 task 域可能非空）",
  })
  ttlAt: Date | null;
}

/** 记忆列表信封。 */
export class EmployeeDeskMemoryListDto {
  @ApiProperty({ type: [EmployeeDeskMemoryItemDto] })
  data: EmployeeDeskMemoryItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** GET /api/employee-desk/sessions/:sessionId/artifacts 查询参数。 */
export class EmployeeDeskSessionArtifactsQueryDto {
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
 * 会话产物行（经执行行 agentSessionId 列/trigger_context 快照反查 execution_artifacts）。
 *
 * downloadUrl 是既有产物下载端点的相对引用，不新开下载通道；下载时仍由
 * 该端点按任务属主口径校验（无权时 403），本列表只证明产物挂在本会话上。
 */
export class EmployeeDeskSessionArtifactItemDto {
  @ApiProperty({ description: "产物索引行 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "所属执行 ID（uuid）" })
  executionId: string;

  @ApiProperty({ description: "产物文件名（裸文件名）" })
  name: string;

  @ApiProperty({ description: "字节数" })
  size: number;

  @ApiProperty({
    description:
      "按扩展名推导的 MIME 类型（未知扩展名为 application/octet-stream）",
  })
  contentType: string;

  @ApiProperty({ type: String, format: "date-time", description: "创建时间" })
  createdAt: Date;

  @ApiProperty({
    description:
      "既有下载端点相对引用：/api/tasks/executions/{executionId}/artifacts/{name}",
  })
  downloadUrl: string;
}

/** 会话产物列表信封。 */
export class EmployeeDeskSessionArtifactListDto {
  @ApiProperty({ type: [EmployeeDeskSessionArtifactItemDto] })
  data: EmployeeDeskSessionArtifactItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}
