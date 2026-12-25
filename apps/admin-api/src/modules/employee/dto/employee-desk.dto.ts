import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/**
 * 员工工位 v1（切片 A）读面/写面 DTO。
 *
 * 冻结契约（docs/plan/employee-desk-v1.md §2.2）：六个 OpenAPI schema 类名固定
 * 为本文件底部的 `EmployeeDeskItemDto` / `EmployeeDeskListDto` /
 * `EmployeeDeskStartSessionRequestDto` / `EmployeeDeskSessionStartedDto` /
 * `EmployeeDeskSessionItemDto` / `EmployeeDeskSessionListDto`，前端类型由
 * `components['schemas']` 派生，禁止手写镜像。
 */

/** 工位行内嵌：能力引用（key + 展示名）。 */
export class EmployeeDeskCapabilityDto {
  @ApiProperty({ description: "能力 key（Capability.key）" })
  key: string;

  @ApiProperty({ description: "能力展示名；能力表缺行时回落为 key" })
  label: string;
}

/** 工位行内嵌：当前版本轻量快照。 */
export class EmployeeDeskCurrentVersionDto {
  @ApiProperty({ description: "版本 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "版本号（同员工内单调递增）" })
  version: number;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  publishedAt: Date | null;
}

/** 工位行内嵌：授权引用。 */
export class EmployeeDeskGrantRefDto {
  @ApiProperty({ description: "授权 ID（uuid）" })
  id: string;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  expiresAt: Date | null;
}

/** 工位列表行（GET /api/employee-desk）。 */
export class EmployeeDeskItemDto {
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

  @ApiProperty({ type: EmployeeDeskGrantRefDto })
  grant: EmployeeDeskGrantRefDto;

  @ApiProperty({
    type: [EmployeeDeskCapabilityDto],
    description: "有效能力 E ∩ G",
  })
  capabilities: EmployeeDeskCapabilityDto[];

  @ApiProperty({ description: "该员工 × 当前用户的线程数" })
  threadCount: number;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  lastActiveAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "UTC 当日剩余会话数；null = 未配置 dailyRuns（不限）",
  })
  remainingDailyRuns: number | null;

  @ApiProperty({ description: "当前用户是否收藏该员工（个人偏好，不是授权）" })
  favorite: boolean;
}

/** 工位列表信封：裸四键（data/total/page/pageSize）。 */
export class EmployeeDeskListDto {
  @ApiProperty({ type: [EmployeeDeskItemDto] })
  data: EmployeeDeskItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 发起员工会话请求体（POST /api/employee-desk/:employeeId/sessions）。 */
export class EmployeeDeskStartSessionRequestDto {
  @ApiProperty({ maxLength: 4000, description: "首轮提问（必填，≤4000 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  prompt: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "会话标题（可选，≤120 字）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "personal 节点 ID（可选；仅配额 node 层参与时使用）",
  })
  @IsOptional()
  @IsUuidShape()
  nodeId?: string;
}

/** 启动响应内嵌：员工轻量引用。 */
export class EmployeeDeskEmployeeRefDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "员工名" })
  name: string;

  @ApiProperty({ description: "锁定版本号" })
  version: number;
}

/** 启动会话 201 响应。 */
export class EmployeeDeskSessionStartedDto {
  @ApiProperty({ description: "会话 ID（uuid）" })
  sessionId: string;

  @ApiProperty({ description: "会话锚点线程 ID（uuid）" })
  threadId: string;

  @ApiProperty({ description: "会话状态（pending）" })
  status: string;

  @ApiProperty({ description: "会话种类（employee_chat）" })
  kind: string;

  @ApiProperty({ type: EmployeeDeskEmployeeRefDto })
  employee: EmployeeDeskEmployeeRefDto;
}

/** 会话历史行（GET /api/employee-desk/:employeeId/sessions）。 */
export class EmployeeDeskSessionItemDto {
  @ApiProperty({ description: "会话 ID（uuid）" })
  sessionId: string;

  @ApiProperty({ description: "线程 ID（uuid）" })
  threadId: string;

  @ApiPropertyOptional({ nullable: true, description: "会话标题" })
  title: string | null;

  /**
   * 标题来源（Wave 28 C3 投影补口）：`auto` | `fallback` | `user` | null。
   * `user` = 用户手工命名（钉住，自动标题不再覆盖）——桌面端据此显示
   * 「已手动命名」并隐藏「重新生成」。存量行/未生成标题为 null。
   */
  @ApiPropertyOptional({
    nullable: true,
    enum: ["auto", "fallback", "user"],
    description: "标题来源；user = 用户手工命名（钉住）",
  })
  titleSource: string | null;

  @ApiProperty({ description: "会话状态" })
  status: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  lastActiveAt: Date | null;
}

/** 会话历史信封。 */
export class EmployeeDeskSessionListDto {
  @ApiProperty({ type: [EmployeeDeskSessionItemDto] })
  data: EmployeeDeskSessionItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 工位列表查询参数（§2.2A：默认 50、上限 100）。 */
export class EmployeeDeskListQueryDto {
  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pageSize?: number = 50;
}

/** 会话历史查询参数（§2.2C：默认 20、上限 100）。 */
export class EmployeeDeskSessionsQueryDto {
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
