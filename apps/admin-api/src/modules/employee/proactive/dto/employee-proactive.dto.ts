import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from "class-validator";

import type { ProactiveReportStatus } from "../proactive-signal";

/**
 * 员工主动汇报（Phase 3 最小主动闭环）的 HTTP 契约。
 *
 * 三个端点都是**当前登录用户视角**：静音开关按「员工 × 用户」存一格，汇报记录
 * 只返回本人的行。管理员也走同一口径，不提供「看别人的静音状态」的面。
 */

/** 静音开关读面 / 写面回执。 */
export class EmployeeProactiveMuteDto {
  @ApiProperty({ format: "uuid", description: "员工 ID" })
  employeeId: string;

  @ApiProperty({
    description:
      "静音开关：真表示只落汇报记录、不推送站内通知；没有表态过时按假返回",
  })
  muted: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "最后一次改动时间；从未改动过时为空",
  })
  updatedAt: Date | null;
}

/** 静音开关写面请求体。 */
export class EmployeeProactiveMuteUpdateDto {
  @ApiProperty({
    description: "目标状态：真 = 静音（只落记录不推送），假 = 恢复推送",
  })
  @IsBoolean()
  muted: boolean;
}

/** 一条主动汇报记录（含被抑制的行）。 */
export class EmployeeProactiveReportItemDto {
  @ApiProperty({ format: "uuid", description: "记录 ID" })
  id: string;

  @ApiProperty({
    description: "信号种类（工作项失败 / 预算超限 / 服务时限超时 / 审批逾期）",
  })
  signal: string;

  @ApiProperty({ description: "汇报类别：异常即时 或 普通进展" })
  reportClass: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "主体标识（工作项或决策单 ID）；信号级汇总时为空",
  })
  subjectId: string | null;

  @ApiProperty({ description: "汇报标题（已过出站脱敏闸）" })
  title: string;

  @ApiProperty({ description: "汇报正文（已过出站脱敏闸）" })
  body: string;

  @ApiProperty({
    enum: ["sent", "suppressed_rate_limited", "suppressed_muted"],
    description:
      "记录状态：已发送 / 因频率上限抑制 / 因用户静音抑制；抑制行照样落库，可查原因",
  })
  status: ProactiveReportStatus;

  @ApiPropertyOptional({
    nullable: true,
    description: "抑制原因（人可读）；已发送的行为空",
  })
  suppressReason: string | null;

  @ApiProperty({ description: "记录生成时间" })
  createdAt: Date;
}

/** 汇报记录列表查询参数（默认 page=1、pageSize=20，上限 100）。 */
export class EmployeeProactiveReportQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, description: "页码，默认 1" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: 100,
    description: "每页条数（限制在 1 到 100）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;

  @ApiPropertyOptional({
    enum: ["sent", "suppressed_rate_limited", "suppressed_muted"],
    description: "只看某一类状态的记录；缺省返回全部（抑制行也在内）",
  })
  @IsOptional()
  @IsIn(["sent", "suppressed_rate_limited", "suppressed_muted"])
  status?: ProactiveReportStatus;
}

/** 汇报记录列表响应信封。 */
export class EmployeeProactiveReportListDto {
  @ApiProperty({
    type: [EmployeeProactiveReportItemDto],
    description: "记录列表",
  })
  data: EmployeeProactiveReportItemDto[];

  @ApiProperty({ description: "总条数" })
  total: number;

  @ApiProperty({ description: "回显的页码" })
  page: number;

  @ApiProperty({ description: "回显的每页条数" })
  pageSize: number;
}

/**
 * 实体行 → 契约行（唯一投影实现）。
 *
 * 刻意**不透出** `employeeId` / `userId` / `windowStartedAt`：前两者由路由与
 * 登录态唯一确定（透出只是冗余的他人标识面），后者是内部判定快照。
 */
export function toProactiveReportItemDto(row: {
  id: string;
  signal: string;
  reportClass: string;
  subjectId: string | null;
  title: string;
  body: string;
  status: ProactiveReportStatus;
  suppressReason: string | null;
  createdAt: Date;
}): EmployeeProactiveReportItemDto {
  return {
    id: row.id,
    signal: row.signal,
    reportClass: row.reportClass,
    subjectId: row.subjectId ?? null,
    title: row.title,
    body: row.body,
    status: row.status,
    suppressReason: row.suppressReason ?? null,
    createdAt: row.createdAt,
  };
}
