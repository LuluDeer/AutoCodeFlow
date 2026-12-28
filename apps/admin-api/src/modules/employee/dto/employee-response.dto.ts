import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { Employee } from "../entities/employee.entity";
import type {
  EmployeeVersion,
  EmployeeTriggerConfig,
} from "../entities/employee-version.entity";
import { TriggerConfigDto } from "./employee.dto";

/**
 * 切片 A 读面响应 DTO。
 *
 * PK-15 / ARCH-23：响应体必须用带 `@ApiProperty` 的专用 DTO——实体没有
 * swagger 元数据，直接标 `type: Employee` 会 emit 空壳 schema（前端生成
 * Record<string, never>，且被 CI 空 schema 闸打红）。
 */
export class EmployeeVersionResponseDto {
  @ApiProperty({ description: "版本 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "所属员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "版本号（同员工内单调递增）" })
  version: number;

  @ApiPropertyOptional({ nullable: true, description: "人格与岗位描述" })
  personaPrompt: string | null;

  @ApiProperty({ type: [String], description: "能力 key 列表" })
  capabilitySet: string[];

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "记忆策略（Phase 0 只存不用）",
  })
  memoryPolicy: Record<string, unknown>;

  @ApiProperty({ type: [TriggerConfigDto], description: "触发器配置列表" })
  triggerConfig: EmployeeTriggerConfig[];

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "审批策略（Phase 0 只存不用）",
  })
  approvalPolicy: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true, description: "版本变更说明" })
  changelog: string | null;

  @ApiProperty({ description: "draft / published / deprecated" })
  status: string;

  @ApiPropertyOptional({ nullable: true })
  createdBy: string | null;

  @ApiPropertyOptional({ nullable: true })
  publishedBy: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  publishedAt: Date | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

export class EmployeeResponseDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  id: string;

  @ApiPropertyOptional({ nullable: true, description: "归属项目 ID" })
  projectId: string | null;

  @ApiProperty({ description: "岗位名" })
  name: string;

  @ApiPropertyOptional({ nullable: true, description: "岗位头衔" })
  title: string | null;

  @ApiPropertyOptional({ nullable: true, description: "岗位头像 URL" })
  avatar: string | null;

  @ApiPropertyOptional({ nullable: true, description: "直接主管员工 ID" })
  managerId: string | null;

  @ApiProperty({ enum: ["L1", "L2"], description: "级别：L1 执行 / L2 主管" })
  grade: string;

  @ApiPropertyOptional({ nullable: true, description: "当前发布版本 ID" })
  currentVersionId: string | null;

  @ApiProperty({ description: "draft / published / archived" })
  status: string;

  @ApiPropertyOptional({ nullable: true })
  createdBy: string | null;

  @ApiPropertyOptional({ nullable: true })
  publishedBy: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  publishedAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "入职时刻（人事域；NULL = 尚未登记）",
  })
  hiredAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "转正时刻（人事域；NULL = 尚未转正）",
  })
  regularizedAt: Date | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/**
 * 列表行内嵌的轻量当前版本引用：只带 id / version / status，
 * 不带人格、能力、触发器配置等全量字段（与详情页的全量快照区分类型）。
 */
export class EmployeeVersionRefDto {
  @ApiProperty({ description: "版本 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "版本号（同员工内单调递增）" })
  version: number;

  @ApiProperty({ description: "draft / published / deprecated" })
  status: string;
}

/** 详情：在员工基础上携带当前版本全量快照。 */
export class EmployeeDetailResponseDto extends EmployeeResponseDto {
  @ApiPropertyOptional({
    nullable: true,
    type: EmployeeVersionResponseDto,
    description: "当前发布版本快照；未发布时为 null",
  })
  currentVersion: EmployeeVersionResponseDto | null;
}

/** 列表行：员工基础字段 + 轻量当前版本引用。 */
export class EmployeeListItemDto extends EmployeeResponseDto {
  @ApiPropertyOptional({
    nullable: true,
    type: EmployeeVersionRefDto,
    description: "当前版本轻量快照；未发布或版本已不可查时为 null",
  })
  currentVersion: EmployeeVersionRefDto | null;
}

/** 列表信封：裸四键（data/total/page/pageSize，与 /applications/:id/releases 同形态）。 */
export class EmployeePageDto {
  @ApiProperty({ type: [EmployeeListItemDto] })
  data: EmployeeListItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 组织树节点（只读视图；事实源是 employee.manager_id + grade）。 */
export class EmployeeOrgTreeNodeDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "岗位名" })
  name: string;

  @ApiPropertyOptional({ nullable: true, description: "岗位头衔" })
  title: string | null;

  @ApiProperty({ enum: ["L1", "L2"], description: "级别" })
  grade: string;

  @ApiProperty({ description: "draft / published / archived" })
  status: string;

  @ApiPropertyOptional({ nullable: true, description: "直接主管员工 ID" })
  managerId: string | null;

  @ApiProperty({ description: "直接下级数量" })
  directReportCount: number;
}

/** GET /api/employees/org-tree 响应：扁平节点 + 根节点 id（同 nodes 顺序）。 */
export class EmployeeOrgTreeDto {
  @ApiProperty({ type: [EmployeeOrgTreeNodeDto] })
  nodes: EmployeeOrgTreeNodeDto[];

  @ApiProperty({ type: [String], description: "根节点员工 ID 列表" })
  roots: string[];
}

export function toVersionDto(
  version: EmployeeVersion,
): EmployeeVersionResponseDto {
  return {
    id: version.id,
    employeeId: version.employeeId,
    version: version.version,
    personaPrompt: version.personaPrompt,
    capabilitySet: version.capabilitySet ?? [],
    memoryPolicy: version.memoryPolicy ?? {},
    triggerConfig: version.triggerConfig ?? [],
    approvalPolicy: version.approvalPolicy ?? {},
    changelog: version.changelog,
    status: version.status,
    createdBy: version.createdBy,
    publishedBy: version.publishedBy,
    publishedAt: version.publishedAt,
    createdAt: version.createdAt,
  };
}

export function toEmployeeDto(employee: Employee): EmployeeResponseDto {
  return {
    id: employee.id,
    projectId: employee.projectId,
    name: employee.name,
    title: employee.title,
    avatar: employee.avatar,
    managerId: employee.managerId,
    grade: employee.grade,
    currentVersionId: employee.currentVersionId,
    status: employee.status,
    createdBy: employee.createdBy,
    publishedBy: employee.publishedBy,
    publishedAt: employee.publishedAt,
    hiredAt: employee.hiredAt,
    regularizedAt: employee.regularizedAt,
    createdAt: employee.createdAt,
    updatedAt: employee.updatedAt,
  };
}

/** 列表行映射：读取服务层挂在实体上的轻量引用（未发布/查不到为 null）。 */
export function toEmployeeListItemDto(
  employee: Employee & { currentVersion?: EmployeeVersionRefDto | null },
): EmployeeListItemDto {
  return {
    ...toEmployeeDto(employee),
    currentVersion: employee.currentVersion ?? null,
  };
}

export function toEmployeeDetailDto(
  employee: Employee,
  currentVersion: EmployeeVersion | null,
): EmployeeDetailResponseDto {
  return {
    ...toEmployeeDto(employee),
    currentVersion: currentVersion ? toVersionDto(currentVersion) : null,
  };
}
