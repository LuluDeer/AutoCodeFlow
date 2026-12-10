import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";
import type {
  EmployeeGrant,
  EmployeeGrantStatus,
} from "../entities/employee-grant.entity";

/**
 * 配额配置（employee_grant.quota，employee-quota-v1 §3.1）。
 *
 * 三条规则全部可选，留空 = 该维不限（存量 `{}` 逐字兼容）。逐维范围在此守门，
 * `dailyRuns <= monthlyRuns` 的跨字段断言在 `EmployeeGrantService.create` 落库前
 * 由纯函数 `assertQuotaCompatible` 完成。
 */
export class EmployeeQuotaDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 10000,
    description: "UTC 自然日内该员工 × 该用户可创建的会话上限；留空不限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  dailyRuns?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 100000,
    description: "滚动 30 天内该员工 × 该用户可创建的会话上限；留空不限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  monthlyRuns?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 1000,
    description: "当前非终态（active/idle）会话数上限；留空不限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxActive?: number;
}

/**
 * 调整已发授权的配额（PATCH /api/employees/:id/grants/:grantId/quota，v2 §2.1）。
 *
 * 三字段全部可选且可传 null：省略 = 保持原值，null = 清除该规则，正整数 = 覆盖。
 * 范围与 `EmployeeQuotaDto` 一致；「至少一个键」与合并后跨字段约束由 service 收口，
 * 复用 v1 `assertQuotaCompatible`。class-validator 的 `@IsOptional` 对 null 跳过
 * 后续校验，故 null 天然放行（本仓 class-validator 未提供 `IsNullable` 装饰器）。
 */
export class UpdateEmployeeGrantQuotaDto {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 10000,
    description: "UTC 自然日会话上限；null 清除该规则，省略保持原值",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  dailyRuns?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 100000,
    description: "滚动 30 天会话上限；null 清除该规则，省略保持原值",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  monthlyRuns?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 1000,
    description: "当前非终态会话数上限；null 清除该规则，省略保持原值",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxActive?: number | null;
}

/**
 * 创建员工授权（POST /api/employees/:id/grants）。
 *
 * 收窄校验由 DB 触发器 `employee_grant_narrowing_guard` 承担（ADR-047 §2.1）：
 * 越岗 / 父链放大 / 元素非字符串一律 SQLSTATE `ACF42`，服务层翻译为
 * `EMPLOYEE_GRANT_INVALID`。这里只做形状与格式校验。
 */
export class CreateEmployeeGrantDto {
  @ApiPropertyOptional({
    enum: ["user", "system"],
    description: "授权主体类别；缺省 user，system 主体仅 ADMIN 可创建",
  })
  @IsOptional()
  @IsIn(["user", "system"])
  principalKind?: "user" | "system";

  @ApiPropertyOptional({
    description:
      "system 主体标识（如 system:schedule）；principalKind=system 时必填",
  })
  @ValidateIf((dto: CreateEmployeeGrantDto) => dto.principalKind === "system")
  @IsString()
  @MaxLength(64)
  @Matches(/^system:[a-z0-9_.:-]+$/, {
    message: "principalRef 必须是 system:<name> 形式",
  })
  principalRef?: string;

  @ApiPropertyOptional({
    description:
      "被授权使用者 ID（users.id，integer）；principalKind=user 或缺省时必填",
  })
  @ValidateIf((dto: CreateEmployeeGrantDto) => dto.principalKind !== "system")
  @IsInt()
  @Min(1)
  userId?: number;

  @ApiPropertyOptional({
    type: [String],
    description: "岗位能力收窄子集（Capability.key）；空数组 = 不额外收窄",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  capabilitySubset?: string[];

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description: "资源级边界（Phase 1 形状 { projects, resources }）",
  })
  @IsOptional()
  @IsObject()
  scopeJson?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: EmployeeQuotaDto,
    description: "配额（三条规则留空即不限）",
  })
  @IsOptional()
  @IsObject()
  quota?: EmployeeQuotaDto;

  @ApiPropertyOptional({
    type: [String],
    description: "允许的设备指纹列表；空数组 = 不限",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  deviceBinding?: string[];

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    description: "过期时刻（ISO 8601）",
  })
  @IsOptional()
  @IsDateString()
  expiryAt?: string;

  @ApiPropertyOptional({ description: "收窄链父授权 ID" })
  @IsOptional()
  @IsUUID()
  parentGrantId?: string;
}

/**
 * 批量创建员工授权（POST /api/employees/:id/grants/batch，employee-grant-batch-v1 §2.1）。
 *
 * 一次向一批**已有用户**发放该员工的全部岗位能力（capabilitySubset=[] 不收窄；
 * 需要收窄走单条 create）。userIds 长度 1–200 且逐项为整数；重复 id 在服务层
 * 去重后只处理一次。quota / expiryAt 是整批共同值。字段级非法由全局
 * ValidationPipe 收口为 400 VALIDATION_FAILED（既有码）。
 */
export class BatchCreateEmployeeGrantDto {
  @ApiProperty({
    type: [Number],
    minItems: 1,
    maxItems: 200,
    description: "被授权的用户 id 列表（1–200，重复项按一次处理）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  userIds: number[];

  @ApiPropertyOptional({
    type: EmployeeQuotaDto,
    description: "配额（三条规则留空即不限）",
  })
  @IsOptional()
  @IsObject()
  quota?: EmployeeQuotaDto;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    description: "过期时刻（ISO 8601）",
  })
  @IsOptional()
  @IsDateString()
  expiryAt?: string;
}

/** 批量授权结果：只报告本次新建与幂等跳过的明细，不回传整行 grant。 */
export class BatchCreateEmployeeGrantResponseDto {
  @ApiProperty({ description: "本次新建授权数" })
  created: number;

  @ApiProperty({ description: "因已有 active 授权而跳过的用户数" })
  skipped: number;

  @ApiProperty({
    type: [String],
    description: "新建授权 id（uuid）列表，与去重后的 userIds 顺序一致",
  })
  createdGrantIds: string[];

  @ApiProperty({ type: [Number], description: "被跳过的用户 id 列表" })
  skippedUserIds: number[];
}

/**
 * 批量撤销员工授权（POST /api/employees/:id/grants/batch-revoke，R344 生命周期 v1
 * §2.1 A-4）。
 *
 * `userIds` 1–200 且逐项为正整数，重复项在服务层去重后只处理一次；`reason` 只进
 * 审计 detail，**不落库**（不新增 revoke_reason 列），长度 ≤200。字段级非法由全局
 * ValidationPipe 收口为 400 VALIDATION_FAILED。
 */
export class BatchRevokeEmployeeGrantDto {
  @ApiProperty({
    type: [Number],
    minItems: 1,
    maxItems: 200,
    description: "要撤销授权的用户 id 列表（1–200，重复项按一次处理）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  userIds: number[];

  @ApiPropertyOptional({
    type: String,
    maxLength: 200,
    description: "撤销原因（只写审计，不落授权行）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** 批量撤销结果：只报告本次真撤销与幂等跳过的明细，不回传整行 grant。 */
export class BatchRevokeEmployeeGrantResponseDto {
  @ApiProperty({ description: "本次实际撤销的授权数" })
  revoked: number;

  @ApiProperty({
    description: "因无 active 授权（已撤销/已过期/从未授权）而跳过的用户数",
  })
  skipped: number;

  @ApiProperty({
    type: [String],
    description: "本次被置为 revoked 的授权 id（uuid）列表",
  })
  revokedGrantIds: string[];

  @ApiProperty({ type: [Number], description: "被跳过的用户 id 列表" })
  skippedUserIds: number[];
}

/**
 * 员工授权响应 DTO。
 *
 * PK-15 / ARCH-23：响应体必须用带 `@ApiProperty` 的专用 DTO——实体没有 swagger
 * 元数据，直接标 `type: EmployeeGrant` 会 emit 空壳 schema。
 */
export class EmployeeGrantResponseDto {
  @ApiProperty({ description: "授权 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "所属员工 ID（uuid）" })
  employeeId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "被授权使用者 ID（users.id）；system 主体行为 NULL",
  })
  userId: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "被授权用户 username（一次批量查询 users；system/已删用户为 NULL）",
  })
  username?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "被授权用户 email（一次批量查询 users；system/已删用户为 NULL）",
  })
  email?: string | null;

  @ApiProperty({ enum: ["user", "system"], description: "授权主体类别" })
  principalKind: "user" | "system";

  @ApiPropertyOptional({
    nullable: true,
    description: "system 主体标识；user 主体行为 NULL",
  })
  principalRef: string | null;

  @ApiPropertyOptional({ nullable: true, description: "父授权 ID" })
  parentGrantId: string | null;

  @ApiProperty({ type: [String], description: "能力收窄子集" })
  capabilitySubset: string[];

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "资源级边界",
  })
  scopeJson: Record<string, unknown>;

  @ApiProperty({
    type: EmployeeQuotaDto,
    description: "配额（三条规则留空即不限）",
  })
  quota: EmployeeQuotaDto;

  @ApiProperty({ type: [String], description: "设备指纹绑定" })
  deviceBinding: string[];

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  expiryAt: Date | null;

  @ApiProperty({
    enum: ["active", "revoked", "expired"],
    description:
      "有效状态：active / revoked / expired（DB active 但 expiryAt 已过 ⇒ 响应 expired）",
  })
  status: EmployeeGrantStatus;

  @ApiPropertyOptional({ nullable: true })
  grantedBy: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  grantedAt: Date;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  revokedAt: Date | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** `list()` 行上附加的可读身份（一次批量查 users 得到，非实体列）。 */
export type EmployeeGrantWithIdentity = EmployeeGrant & {
  username?: string | null;
  email?: string | null;
};

/**
 * 实体 → 响应 DTO。`status` 返回**有效状态**：DB 仍为 `active` 但 `expiryAt <= now`
 * 时按 `expired` 输出——即使清扫尚未跑到，管理端也不说谎（R344 §2.1 A-4）。
 */
export function toEmployeeGrantDto(
  grant: EmployeeGrantWithIdentity,
  now: Date = new Date(),
): EmployeeGrantResponseDto {
  const expired =
    grant.status === "active" &&
    grant.expiryAt !== null &&
    grant.expiryAt.getTime() <= now.getTime();
  return {
    id: grant.id,
    employeeId: grant.employeeId,
    userId: grant.userId,
    username: grant.username ?? null,
    email: grant.email ?? null,
    principalKind: grant.principalKind,
    principalRef: grant.principalRef,
    parentGrantId: grant.parentGrantId,
    capabilitySubset: grant.capabilitySubset ?? [],
    scopeJson: grant.scopeJson ?? {},
    quota: (grant.quota ?? {}) as EmployeeQuotaDto,
    deviceBinding: grant.deviceBinding ?? [],
    expiryAt: grant.expiryAt,
    status: expired ? "expired" : grant.status,
    grantedBy: grant.grantedBy,
    grantedAt: grant.grantedAt,
    revokedAt: grant.revokedAt,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
  };
}
