import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import type {
  EmployeeClone,
  EmployeeCloneAutonomyPolicy,
  EmployeeCloneAutonomyTier,
  EmployeeCloneStatus,
} from "../entities/employee-clone.entity";

/**
 * PATCH /api/employee-clones/:id/autonomy 的单条规则。
 *
 * 只允许 `green | yellow | red`；`action` 必须存在于员工版本的
 * `approval_policy.tiers`，且档位不得比员工默认更松（服务层校验，非法 400
 * `EMPLOYEE_CLONE_AUTONOMY_INVALID`）。
 */
export class EmployeeCloneAutonomyRuleDto {
  @ApiProperty({
    description: "动作标识（必须存在于员工版本 approval_policy）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  action: string;

  @ApiProperty({
    enum: ["green", "yellow", "red"],
    description: "三色档位：green 自主 / yellow 报备 / red 人批",
  })
  @IsIn(["green", "yellow", "red"])
  tier: EmployeeCloneAutonomyTier;
}

/** PATCH /api/employee-clones/:id/autonomy 请求体。 */
export class UpdateEmployeeCloneAutonomyDto {
  @ApiProperty({
    type: [EmployeeCloneAutonomyRuleDto],
    description: "分身自主权规则；空数组 = 完全继承员工默认",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeCloneAutonomyRuleDto)
  rules: EmployeeCloneAutonomyRuleDto[];
}

/** POST /api/employees/:employeeId/clones 请求体。 */
export class CreateEmployeeCloneDto {
  @ApiProperty({ description: "业务人员 users.id（正整数）", minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  userId: number;
}

/** 分身响应行（列表 / 创建 / 暂停 / 恢复 / 改自主权共用）。 */
export class EmployeeCloneResponseDto {
  @ApiProperty({ description: "分身 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "创建时锁定的员工版本 ID（uuid）" })
  employeeVersionId: string;

  @ApiProperty({ description: "业务人员 users.id（int）" })
  ownerUserId: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "业务人员 username（一次批量查询 users；查不到为 NULL）",
  })
  ownerUsername?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "业务人员 email（一次批量查询 users；查不到为 NULL）",
  })
  ownerEmail?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "授权来源 employee_grant.id",
  })
  grantId: string | null;

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description:
      "三色自主权：{ version, rules: [{ action, tier }] }；空对象 = 继承",
  })
  autonomyPolicy: EmployeeCloneAutonomyPolicy;

  @ApiProperty({
    enum: ["provisioning", "active", "paused", "revoked"],
    description: "分身状态",
  })
  status: EmployeeCloneStatus;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  lastActiveAt: Date | null;
}

/** 行上附带的用户身份（username/email 均为可空——用户查不到时为 NULL）。 */
export interface EmployeeCloneOwnerIdentity {
  username: string | null;
  email: string | null;
}

/** 实体 → 响应 DTO。 */
export function toEmployeeCloneDto(
  clone: EmployeeClone,
  owner?: EmployeeCloneOwnerIdentity | null,
): EmployeeCloneResponseDto {
  return {
    id: clone.id,
    employeeId: clone.employeeId,
    employeeVersionId: clone.employeeVersionId,
    ownerUserId: clone.ownerUserId,
    ownerUsername: owner?.username ?? null,
    ownerEmail: owner?.email ?? null,
    grantId: clone.grantId,
    autonomyPolicy: clone.autonomyPolicy ?? {},
    status: clone.status,
    createdAt: clone.createdAt,
    lastActiveAt: clone.lastActiveAt,
  };
}
