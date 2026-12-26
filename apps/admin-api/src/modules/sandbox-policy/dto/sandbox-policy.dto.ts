import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  SANDBOX_MODES,
  SANDBOX_NETWORK_MODES,
  SANDBOX_SCOPE_TYPES,
  type SandboxMode,
  type SandboxNetworkMode,
  type SandboxScopeType,
} from "../sandbox-policy.types";

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return value;
}

export class CreateSandboxPolicyDto {
  @ApiProperty({
    enum: SANDBOX_SCOPE_TYPES,
    description: "策略作用域粒度：global / project / employee / capability",
  })
  @IsIn(SANDBOX_SCOPE_TYPES)
  scopeType: SandboxScopeType;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "作用域实体 UUID；scopeType=global 时必须为空/省略，其余作用域必填",
    example: "00000000-0000-0000-0000-000000000001",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  scopeId?: string | null;

  @ApiProperty({
    description: "策略名称（1-120 字符）",
    example: "生产财务员工只读沙箱",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({
    enum: SANDBOX_MODES,
    default: "workspace_only",
    description:
      "沙箱隔离级别：strict_confined > workspace_only > standard > disabled",
  })
  @IsOptional()
  @IsIn(SANDBOX_MODES)
  mode?: SandboxMode;

  @ApiPropertyOptional({
    default: true,
    description: "执行器宿主机沙箱不可用时是否 fail-closed 拒绝执行",
  })
  @IsOptional()
  @IsBoolean()
  failClosedWhenUnavailable?: boolean;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: "允许读取的目录路径白名单（禁止含 .. 越级）",
    example: ["/workspace", "/data/readonly"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  allowedReadPaths?: string[];

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: "允许写入的目录路径白名单（禁止含 .. 越级）",
    example: ["/workspace/output"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  allowedWritePaths?: string[];

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: "禁止执行的命令或二进制黑名单（合成时取并集）",
    example: ["rm -rf", "curl", "nc"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  deniedCommands?: string[];

  @ApiPropertyOptional({
    enum: SANDBOX_NETWORK_MODES,
    default: "none",
    description: "出站网络策略：none > allowlist > unrestricted",
  })
  @IsOptional()
  @IsIn(SANDBOX_NETWORK_MODES)
  networkMode?: SandboxNetworkMode;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description:
      "networkMode=allowlist 时允许访问的主机名或子域通配（如 api.example.com / *.internal.corp）",
    example: ["api.github.com", "*.internal.corp"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  allowedHosts?: string[];

  @ApiPropertyOptional({
    nullable: true,
    description: "单次执行内存上限（MB），null 表示不限制",
    example: 1024,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(16)
  @Max(1048576)
  maxMemoryMb?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "单次执行 CPU 时间上限（秒），null 表示不限制",
    example: 120,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(1)
  @Max(86400)
  maxCpuSeconds?: number | null;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用该策略",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateSandboxPolicyDto {
  @ApiPropertyOptional({
    enum: SANDBOX_SCOPE_TYPES,
    description: "策略作用域粒度",
  })
  @IsOptional()
  @IsIn(SANDBOX_SCOPE_TYPES)
  scopeType?: SandboxScopeType;

  @ApiPropertyOptional({
    nullable: true,
    description: "作用域实体 UUID；scopeType=global 时必须为 null",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  scopeId?: string | null;

  @ApiPropertyOptional({ description: "策略名称（1-120 字符）" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: SANDBOX_MODES, description: "沙箱隔离级别" })
  @IsOptional()
  @IsIn(SANDBOX_MODES)
  mode?: SandboxMode;

  @ApiPropertyOptional({ description: "沙箱不可用时是否 fail-closed" })
  @IsOptional()
  @IsBoolean()
  failClosedWhenUnavailable?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: "允许读取的目录路径白名单",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  allowedReadPaths?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "允许写入的目录路径白名单",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  allowedWritePaths?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "禁止执行的命令黑名单",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  deniedCommands?: string[];

  @ApiPropertyOptional({
    enum: SANDBOX_NETWORK_MODES,
    description: "出站网络策略",
  })
  @IsOptional()
  @IsIn(SANDBOX_NETWORK_MODES)
  networkMode?: SandboxNetworkMode;

  @ApiPropertyOptional({
    type: [String],
    description: "出站白名单主机列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  allowedHosts?: string[];

  @ApiPropertyOptional({
    nullable: true,
    description: "单次执行内存上限（MB）；传 null 清空上限",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(16)
  @Max(1048576)
  maxMemoryMb?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "单次执行 CPU 时间上限（秒）；传 null 清空上限",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(1)
  @Max(86400)
  maxCpuSeconds?: number | null;

  @ApiPropertyOptional({ description: "是否启用该策略" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class ListSandboxPoliciesQueryDto {
  @ApiPropertyOptional({ enum: SANDBOX_SCOPE_TYPES })
  @IsOptional()
  @IsIn(SANDBOX_SCOPE_TYPES)
  scopeType?: SandboxScopeType;

  @ApiPropertyOptional({ description: "按作用域对象 UUID 精确筛选" })
  @IsOptional()
  @IsUuidShape()
  scopeId?: string;

  @ApiPropertyOptional({ enum: SANDBOX_MODES })
  @IsOptional()
  @IsIn(SANDBOX_MODES)
  mode?: SandboxMode;

  @ApiPropertyOptional({ enum: SANDBOX_NETWORK_MODES })
  @IsOptional()
  @IsIn(SANDBOX_NETWORK_MODES)
  networkMode?: SandboxNetworkMode;

  @ApiPropertyOptional({ description: "按启用态筛选（true / false）" })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: "按策略名称关键字模糊搜索" })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class ResolveSandboxPolicyDto {
  @ApiPropertyOptional({
    nullable: true,
    description: "项目 UUID（可选）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "数字员工 UUID（可选）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  employeeId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "能力 UUID（可选）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  capabilityId?: string | null;
}

export class SandboxPolicyViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: SANDBOX_SCOPE_TYPES })
  scopeType: SandboxScopeType;

  @ApiProperty({ nullable: true, type: String })
  scopeId: string | null;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: SANDBOX_MODES })
  mode: SandboxMode;

  @ApiProperty()
  failClosedWhenUnavailable: boolean;

  @ApiProperty({ type: [String] })
  allowedReadPaths: string[];

  @ApiProperty({ type: [String] })
  allowedWritePaths: string[];

  @ApiProperty({ type: [String] })
  deniedCommands: string[];

  @ApiProperty({ enum: SANDBOX_NETWORK_MODES })
  networkMode: SandboxNetworkMode;

  @ApiProperty({ type: [String] })
  allowedHosts: string[];

  @ApiProperty({ nullable: true, type: Number })
  maxMemoryMb: number | null;

  @ApiProperty({ nullable: true, type: Number })
  maxCpuSeconds: number | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ nullable: true, type: Number })
  updatedBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class SandboxPolicyListDto {
  @ApiProperty({ type: [SandboxPolicyViewDto] })
  items: SandboxPolicyViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class AppliedSandboxPolicyRefDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: SANDBOX_SCOPE_TYPES })
  scopeType: SandboxScopeType;

  @ApiProperty({ nullable: true, type: String })
  scopeId: string | null;

  @ApiProperty({ enum: SANDBOX_MODES })
  mode: SandboxMode;

  @ApiProperty({ enum: SANDBOX_NETWORK_MODES })
  networkMode: SandboxNetworkMode;

  @ApiProperty()
  failClosedWhenUnavailable: boolean;
}

export class SandboxScopeContextDto {
  @ApiProperty({ nullable: true, type: String })
  projectId: string | null;

  @ApiProperty({ nullable: true, type: String })
  employeeId: string | null;

  @ApiProperty({ nullable: true, type: String })
  capabilityId: string | null;
}

export class EffectiveSandboxPolicyDto {
  @ApiProperty({ enum: SANDBOX_MODES })
  mode: SandboxMode;

  @ApiProperty()
  failClosedWhenUnavailable: boolean;

  @ApiProperty({ type: [String] })
  allowedReadPaths: string[];

  @ApiProperty({ type: [String] })
  allowedWritePaths: string[];

  @ApiProperty({ type: [String] })
  deniedCommands: string[];

  @ApiProperty({ enum: SANDBOX_NETWORK_MODES })
  networkMode: SandboxNetworkMode;

  @ApiProperty({ type: [String] })
  allowedHosts: string[];

  @ApiProperty({ nullable: true, type: Number })
  maxMemoryMb: number | null;

  @ApiProperty({ nullable: true, type: Number })
  maxCpuSeconds: number | null;

  @ApiProperty({
    description: "是否至少命中一条启用的策略（false 表示采用缺省基线）",
  })
  hasMatchedPolicy: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      "最高优先级命中策略 ID（按 capability > employee > project > global）",
  })
  primaryPolicyId: string | null;

  @ApiProperty({
    enum: SANDBOX_SCOPE_TYPES,
    isArray: true,
    description: "命中作用域层级列表（由高优先级到低优先级）",
  })
  matchedScopes: SandboxScopeType[];

  @ApiProperty({ type: [AppliedSandboxPolicyRefDto] })
  appliedPolicies: AppliedSandboxPolicyRefDto[];

  @ApiProperty({ type: SandboxScopeContextDto })
  scopeContext: SandboxScopeContextDto;

  @ApiProperty({ description: "合成后沙箱姿态规范化 JSON 的 SHA-256 指纹" })
  snapshotHash: string;

  @ApiProperty({ description: "策略合成快照生成时间（ISO 8601）" })
  resolvedAt: string;
}
