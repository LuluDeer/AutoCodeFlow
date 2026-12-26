import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";
import {
  CAPABILITY_REVISION_ACTIONS,
  type CapabilityRevisionAction,
} from "../entities/capability-installation-revision.entity";

/** 单条安装修订历史记录（`configSnapshot` 敏感字段已脱敏）。 */
export class CapabilityInstallationRevisionDto {
  @ApiProperty({ description: "修订记录 UUID" })
  id: string;

  @ApiProperty({ description: "所属安装行 UUID" })
  installationId: string;

  @ApiProperty({ description: "被安装能力 UUID" })
  capabilityId: string;

  @ApiProperty({
    description: "同一安装实例内的单调递增修订号（从 1 开始）",
    example: 2,
  })
  revisionNo: number;

  @ApiProperty({ description: "该修订生效的能力/技能包版本", example: "1.2.0" })
  version: string;

  @ApiProperty({
    enum: CAPABILITY_REVISION_ACTIONS,
    description: "修订触发动作：install | upgrade | rollback | config_update",
    example: "upgrade",
  })
  action: CapabilityRevisionAction;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "该修订对应的配置/参数快照（敏感字段已脱敏）",
    example: { timeoutMs: 5000, apiKey: "[REDACTED]" },
  })
  configSnapshot: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    description: "变更说明或回滚原因",
    example: "Upgrade to 1.2.0",
  })
  changeNote: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "操作人用户标识（空表示系统动作）",
    example: "7",
  })
  actorUserId: string | null;

  @ApiProperty({ type: Date, description: "修订记录创建时间（ISO 8601）" })
  createdAt: Date;
}

/** `GET /api/capability-installations/:id/revisions` 响应体。 */
export class CapabilityInstallationRevisionListDto {
  @ApiProperty({ description: "安装行 UUID" })
  installationId: string;

  @ApiProperty({ description: "安装行当前生效版本号", example: "1.2.0" })
  currentVersion: string;

  @ApiProperty({
    type: [CapabilityInstallationRevisionDto],
    description: "按 revisionNo DESC 排列的修订历史列表",
  })
  items: CapabilityInstallationRevisionDto[];

  @ApiProperty({
    type: [CapabilityInstallationRevisionDto],
    description: "同 items（与站内列表双键惯例保持一致）",
  })
  list: CapabilityInstallationRevisionDto[];

  @ApiProperty({ description: "修订总条数", example: 2 })
  total: number;
}

/** `GET /api/capability-installations/:id/revisions/diff?from=1&to=2` 查询参数。 */
export class DiffCapabilityRevisionsQueryDto {
  @ApiProperty({
    type: Number,
    minimum: 1,
    description: "对比起始修订号（正整数）",
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  from: number;

  @ApiProperty({
    type: Number,
    minimum: 1,
    description: "对比目标修订号（正整数）",
    example: 2,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  to: number;
}

export class RevisionVersionDiffDto {
  @ApiProperty({ description: "版本号是否发生变化", example: true })
  changed: boolean;

  @ApiProperty({ description: "起始修订版本号", example: "1.0.0" })
  from: string;

  @ApiProperty({ description: "目标修订版本号", example: "2.0.0" })
  to: string;
}

export class RevisionConfigAddedEntryDto {
  @ApiProperty({
    description: "新增配置键（嵌套对象采用点分路径）",
    example: "retry.maxAttempts",
  })
  path: string;

  @ApiProperty({ description: "新增的值（敏感键已脱敏为 [REDACTED]）" })
  value: unknown;

  @ApiProperty({ description: "是否命中敏感字段脱敏", example: false })
  sensitive: boolean;
}

export class RevisionConfigRemovedEntryDto {
  @ApiProperty({
    description: "被删除的配置键（嵌套对象采用点分路径）",
    example: "legacyMode",
  })
  path: string;

  @ApiProperty({ description: "被删除前的旧值（敏感键已脱敏为 [REDACTED]）" })
  value: unknown;

  @ApiProperty({ description: "是否命中敏感字段脱敏", example: false })
  sensitive: boolean;
}

export class RevisionConfigModifiedEntryDto {
  @ApiProperty({
    description: "变更的配置键（嵌套对象采用点分路径）",
    example: "timeoutMs",
  })
  path: string;

  @ApiProperty({ description: "变更前的值（敏感键已脱敏为 [REDACTED]）" })
  before: unknown;

  @ApiProperty({ description: "变更后的值（敏感键已脱敏为 [REDACTED]）" })
  after: unknown;

  @ApiProperty({ description: "是否命中敏感字段脱敏", example: false })
  sensitive: boolean;
}

export class RevisionConfigDiffDto {
  @ApiProperty({
    type: [RevisionConfigAddedEntryDto],
    description: "新增的配置键列表",
  })
  added: RevisionConfigAddedEntryDto[];

  @ApiProperty({
    type: [RevisionConfigModifiedEntryDto],
    description: "值发生变更的配置键列表",
  })
  modified: RevisionConfigModifiedEntryDto[];

  @ApiProperty({
    type: [RevisionConfigRemovedEntryDto],
    description: "被删除的配置键列表",
  })
  removed: RevisionConfigRemovedEntryDto[];
}

export class RevisionDiffSummaryDto {
  @ApiProperty({ description: "版本号是否变化" })
  versionChanged: boolean;

  @ApiProperty({ description: "新增配置键数量" })
  addedCount: number;

  @ApiProperty({ description: "变更配置键数量" })
  modifiedCount: number;

  @ApiProperty({ description: "删除配置键数量" })
  removedCount: number;
}

/** `GET /api/capability-installations/:id/revisions/diff` 响应体。 */
export class CapabilityInstallationRevisionDiffDto {
  @ApiProperty({ description: "安装行 UUID" })
  installationId: string;

  @ApiProperty({ description: "被安装能力 UUID" })
  capabilityId: string;

  @ApiProperty({ description: "起始修订号", example: 1 })
  fromRevision: number;

  @ApiProperty({ description: "目标修订号", example: 2 })
  toRevision: number;

  @ApiProperty({ description: "起始版本号", example: "1.0.0" })
  fromVersion: string;

  @ApiProperty({ description: "目标版本号", example: "2.0.0" })
  toVersion: string;

  @ApiProperty({ type: RevisionVersionDiffDto, description: "版本号变化详情" })
  version: RevisionVersionDiffDto;

  @ApiProperty({
    type: RevisionConfigDiffDto,
    description: "配置快照字段级差异（敏感值已脱敏）",
  })
  configDiff: RevisionConfigDiffDto;

  @ApiProperty({ description: "是否存在任意版本或配置差异" })
  hasChanges: boolean;

  @ApiProperty({ type: RevisionDiffSummaryDto, description: "差异统计摘要" })
  summary: RevisionDiffSummaryDto;
}

/** `POST /api/capability-installations/:id/rollback` 请求体。 */
export class RollbackCapabilityInstallationDto {
  @ApiProperty({
    type: Number,
    minimum: 1,
    description: "要回滚到的目标历史修订号（正整数）",
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  targetRevision: number;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "可选回滚原因（记入新修订 changeNote 与审计日志）",
    example: "Regression in v2.0.0 timeout handling",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** `POST /api/capability-installations/:id/rollback` 响应体。 */
export class CapabilityInstallationRollbackResultDto {
  @ApiProperty({ description: "安装行 UUID" })
  installationId: string;

  @ApiProperty({ description: "被安装能力 UUID" })
  capabilityId: string;

  @ApiProperty({ description: "回滚前的版本号", example: "2.0.0" })
  previousVersion: string;

  @ApiProperty({ description: "回滚后生效的版本号", example: "1.0.0" })
  version: string;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "回滚后生效的配置快照（敏感字段已脱敏）",
  })
  configSnapshot: Record<string, unknown>;

  @ApiProperty({ description: "回滚所依据的历史修订号", example: 1 })
  rolledBackToRevision: number;

  @ApiProperty({
    type: CapabilityInstallationRevisionDto,
    description: "本次回滚新生成的修订记录（action='rollback'）",
  })
  revision: CapabilityInstallationRevisionDto;
}
