import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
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
 * `EmployeeGrantRequestSummaryDto` / `EmployeeGrantRequestDecisionDto`；
 * 本人撤销 `EmployeeGrantRequestCancelDto` / `EmployeeGrantRequestCancelResponseDto`。
 */

/** 目录列表查询参数：默认 20、上限 100；q 按员工名/岗位过滤。 */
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

  @ApiPropertyOptional({
    maxLength: 100,
    description: "按员工名/岗位大小写不敏感子串过滤；trim 后空串等价不过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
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

  @ApiProperty({ description: "当前用户是否收藏该员工（个人偏好，不是授权）" })
  favorite: boolean;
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

  @ApiProperty({ enum: ["pending", "approved", "rejected", "cancelled"] })
  status: "pending" | "approved" | "rejected" | "cancelled";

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
    enum: ["pending", "approved", "rejected", "cancelled"],
    description: "状态过滤；缺省返回全部",
  })
  @IsOptional()
  @IsIn(["pending", "approved", "rejected", "cancelled"])
  status?: "pending" | "approved" | "rejected" | "cancelled";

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

  @ApiProperty({ enum: ["pending", "approved", "rejected", "cancelled"] })
  status: "pending" | "approved" | "rejected" | "cancelled";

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

/** 批量批准 / 批量拒绝共用请求体：ids 按请求顺序逐条处理，1–50 且不重复。 */
export class EmployeeGrantRequestBatchDecisionDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 50,
    description: "申请 ID 列表（1–50 条，uuid 形状，不允许重复）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUuidShape({ each: true })
  ids: string[];

  @ApiPropertyOptional({
    maxLength: 500,
    description: "决定备注（可选，≤500 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** 批量成功项：批准带 grantId，拒绝不带。 */
export class EmployeeGrantRequestBatchSuccessDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({
    enum: ["approved", "rejected"],
    description: "处理后的申请状态",
  })
  status: "approved" | "rejected";

  @ApiPropertyOptional({
    description: "批准生成的授权 ID（uuid）；拒绝项不返回该字段",
  })
  grantId?: string;
}

/** 批量失败项：只回传稳定错误码，不泄露内部信息。 */
export class EmployeeGrantRequestBatchFailureDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "失败错误码（AppError.errorCode）" })
  errorCode: string;
}

/** 批量审批结果：允许部分成功，succeeded/failed 顺序与请求 ids 一致。 */
export class EmployeeGrantRequestBatchResultDto {
  @ApiProperty({ description: "请求处理的申请数" })
  requested: number;

  @ApiProperty({ type: [EmployeeGrantRequestBatchSuccessDto] })
  succeeded: EmployeeGrantRequestBatchSuccessDto[];

  @ApiProperty({ type: [EmployeeGrantRequestBatchFailureDto] })
  failed: EmployeeGrantRequestBatchFailureDto[];
}

/** 本人撤销 pending 申请的请求体（R354 §2.1 A-2）：reason 可空，最长 200 字。 */
export class EmployeeGrantRequestCancelDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description: "撤销理由（可选，≤200 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** 本人撤销成功响应：只回 id / status / decidedAt，不回决定人/备注/grant。 */
export class EmployeeGrantRequestCancelResponseDto {
  @ApiProperty({ description: "申请 ID（uuid）" })
  id: string;

  @ApiProperty({ enum: ["cancelled"] })
  status: "cancelled";

  @ApiProperty({ type: String, format: "date-time" })
  decidedAt: Date;
}
