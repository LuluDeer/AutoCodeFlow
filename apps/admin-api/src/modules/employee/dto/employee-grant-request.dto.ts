import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  EmployeeDeskCapabilityDto,
  EmployeeDeskCurrentVersionDto,
} from "./employee-desk.dto";

/**
 * R347 切片 A：员工授权申请 v1 的 DTO 契约（`docs/plan/employee-grant-request-v1.md`
 * §2.1 A-2 / A-3）。
 *
 * 前端类型一律从生成 schema 派生，禁止手写镜像。命名与本文件一一对应：
 * 目录 `EmployeeDirectoryItemDto` / `EmployeeDirectoryListDto`；
 * 用户申请 `EmployeeGrantRequestCreateDto` / `EmployeeGrantRequestResponseDto` /
 * `EmployeeGrantRequestMineItemDto` / `EmployeeGrantRequestMineListDto`；
 * 管理队列 `EmployeeGrantRequestItemDto` / `EmployeeGrantRequestListDto` /
 * `EmployeeGrantRequestSummaryDto` / `EmployeeGrantRequestDecisionDto`。
 */

/** 目录列表查询参数：默认 20、上限 100。 */
export class EmployeeDirectoryQueryDto {
  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}

/** 目录行：已发布员工 + 当前用户可见的申请/授权状态。 */
export class EmployeeDirectoryItemDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "员工名" })
  name: string;

  @ApiPropertyOptional({ nullable: true, description: "岗位头衔" })
  title: string | null;

  @ApiPropertyOptional({ nullable: true, description: "岗位头像 URL" })
  avatar: string | null;

  @ApiProperty({ type: EmployeeDeskCurrentVersionDto })
  currentVersion: EmployeeDeskCurrentVersionDto;

  @ApiProperty({
    type: [EmployeeDeskCapabilityDto],
    description: "员工当前版本能力（未做 grant 收窄）",
  })
  capabilities: EmployeeDeskCapabilityDto[];

  @ApiProperty({
    enum: ["granted", "pending", "none"],
    description: "当前用户对该员工的状态：已授权 / 待审批 / 可申请",
  })
  grantState: "granted" | "pending" | "none";

  @ApiPropertyOptional({
    nullable: true,
    description:
      "当前用户该员工 pending 申请 id；grantState != pending 时为 null",
  })
  pendingRequestId: string | null;
}

/** 目录列表信封：与工位同款裸四键。 */
export class EmployeeDirectoryListDto {
  @ApiProperty({ type: [EmployeeDirectoryItemDto] })
  data: EmployeeDirectoryItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 用户提交授权申请请求体。 */
export class EmployeeGrantRequestCreateDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description: "申请理由（可选，≤500 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** 创建申请响应。 */
export class EmployeeGrantRequestResponseDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ enum: ["pending"], description: "申请状态" })
  status: "pending";

  @ApiProperty({ type: String, format: "date-time" })
  requestedAt: Date;
}

/** 我的申请列表查询参数：默认 20、上限 100。 */
export class EmployeeGrantRequestMineQueryDto {
  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}

/** 我的申请行。 */
export class EmployeeGrantRequestMineItemDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "员工名" })
  employeeName: string;

  @ApiProperty({ enum: ["pending", "approved", "rejected"] })
  status: "pending" | "approved" | "rejected";

  @ApiPropertyOptional({ nullable: true, description: "申请理由" })
  reason: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  requestedAt: Date;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  decidedAt: Date | null;

  @ApiPropertyOptional({ nullable: true, description: "管理员决定备注" })
  decisionNote: string | null;
}

/** 我的申请列表信封。 */
export class EmployeeGrantRequestMineListDto {
  @ApiProperty({ type: [EmployeeGrantRequestMineItemDto] })
  data: EmployeeGrantRequestMineItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 管理队列查询参数：status 可选、默认 20、上限 100。 */
export class EmployeeGrantRequestListQueryDto {
  @ApiPropertyOptional({
    enum: ["pending", "approved", "rejected"],
    description: "状态过滤；缺省返回全部",
  })
  @IsOptional()
  @IsIn(["pending", "approved", "rejected"])
  status?: "pending" | "approved" | "rejected";

  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}

/** 管理队列行：申请 + 员工名 + 申请人身份。 */
export class EmployeeGrantRequestItemDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "员工名" })
  employeeName: string;

  @ApiProperty({ description: "申请人 user id" })
  userId: number;

  @ApiPropertyOptional({ nullable: true, description: "申请人用户名" })
  username: string | null;

  @ApiPropertyOptional({ nullable: true, description: "申请人邮箱" })
  email: string | null;

  @ApiProperty({ enum: ["pending", "approved", "rejected"] })
  status: "pending" | "approved" | "rejected";

  @ApiPropertyOptional({ nullable: true, description: "申请理由" })
  reason: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  requestedAt: Date;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  decidedAt: Date | null;

  @ApiPropertyOptional({ nullable: true, description: "决定人用户名" })
  decidedBy: string | null;

  @ApiPropertyOptional({ nullable: true, description: "管理员决定备注" })
  decisionNote: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "批准生成的 grant id（rejected/pending 为 null）",
  })
  grantId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** 管理队列信封。 */
export class EmployeeGrantRequestListDto {
  @ApiProperty({ type: [EmployeeGrantRequestItemDto] })
  data: EmployeeGrantRequestItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 待审批角标。 */
export class EmployeeGrantRequestSummaryDto {
  @ApiProperty({ description: "pending 申请数" })
  pending: number;
}

/** 审批 / 拒绝共用请求体。 */
export class EmployeeGrantRequestDecisionDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description: "决定备注（可选，≤500 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** 批准响应。 */
export class EmployeeGrantRequestApproveResponseDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ enum: ["approved"] })
  status: "approved";

  @ApiProperty({ description: "批准的授权 ID（uuid）" })
  grantId: string;

  @ApiProperty({ type: String, format: "date-time" })
  decidedAt: Date;
}

/** 拒绝响应。 */
export class EmployeeGrantRequestRejectResponseDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ enum: ["rejected"] })
  status: "rejected";

  @ApiProperty({ type: String, format: "date-time" })
  decidedAt: Date;
}
