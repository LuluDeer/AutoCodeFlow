import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

import { PageQueryDto } from "../../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import type { EmployeeSessionArchive } from "../entities/employee-session-archive.entity";

/** 摘要上限（与任务书一致；显式 summary 与确定性摘要同限）。 */
export const SESSION_ARCHIVE_SUMMARY_MAX = 4000;

/**
 * POST /employee-session-archives 请求体。
 *
 * `summary` 省略时由服务层生成确定性摘要（员工名 + 线程状态 + 创建时间 +
 * 会话标题）；显式传入则原样落库（仍受 4000 字上限）。
 */
export class CreateEmployeeSessionArchiveDto {
  @ApiProperty({ description: "被归档的 agent_thread.id（uuid）" })
  @IsUuidShape()
  threadId: string;

  @ApiPropertyOptional({
    maxLength: SESSION_ARCHIVE_SUMMARY_MAX,
    description: "自定义摘要；省略时生成确定性摘要",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_ARCHIVE_SUMMARY_MAX)
  summary?: string;
}

/** GET /employee-session-archives 查询参数（分页 + 可选 employeeId 过滤）。 */
export class ListEmployeeSessionArchivesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: "按员工过滤（uuid）；仅 ADMIN 可跨员工查看",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;
}

/** 归档详情/列表行响应。 */
export class EmployeeSessionArchiveDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  cloneId: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  userId: number | null;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ format: "uuid" })
  threadId: string;

  @ApiProperty({ type: String })
  summary: string;

  @ApiProperty({ type: String, format: "date-time" })
  archivedAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;
}

/** 分页信封：data / total / page / pageSize（与 quota-layers 同款）。 */
export class EmployeeSessionArchiveListDto {
  @ApiProperty({ type: [EmployeeSessionArchiveDto] })
  data: EmployeeSessionArchiveDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 实体行 → 响应 DTO（时间统一 ISO 字符串，避免跨进程 Date 序列化漂移）。 */
export function toEmployeeSessionArchiveDto(
  row: EmployeeSessionArchive,
): EmployeeSessionArchiveDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    cloneId: row.cloneId,
    userId: row.userId,
    sessionId: row.sessionId,
    threadId: row.threadId,
    summary: row.summary,
    archivedAt: new Date(row.archivedAt).toISOString(),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}
