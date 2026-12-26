import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  CREDENTIAL_KINDS,
  type CredentialKind,
} from "../../../user-credentials/entities/user-credential.entity";
import {
  EMPLOYEE_ENV_VALUE_KINDS,
  type EmployeeEnvValueKind,
} from "../entities/employee-env-binding.entity";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_PLAIN_VALUE_LENGTH,
  type CredentialRefStatus,
} from "../env-binding.validation";

export const CREDENTIAL_REF_STATUSES: readonly CredentialRefStatus[] = [
  "active",
  "revoked",
  "expired",
  "refresh_failed",
  "missing",
] as const;

/**
 * `PUT /employees/:employeeId/env-bindings/:envKey` 请求体。
 *
 * `valueKind === "plain_config"` 时仅填写 `plainValue`；
 * `valueKind === "credential_ref"` 时仅填写 `credentialId`。
 * 业务级校验（含禁止系统变量、疑似密钥模式拦截、凭据状态检查）统一在服务层收口。
 */
export class UpsertEmployeeEnvBindingBodyDto {
  @ApiProperty({
    enum: EMPLOYEE_ENV_VALUE_KINDS,
    description:
      "值类型：plain_config（非敏感配置）或 credential_ref（凭据引用）",
  })
  @IsIn(EMPLOYEE_ENV_VALUE_KINDS)
  valueKind: EmployeeEnvValueKind;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_PLAIN_VALUE_LENGTH,
    description:
      "非敏感配置值（仅 valueKind=plain_config 时必填；自动拒绝疑似密钥模式）",
    example: "https://erp.example.com/api/v1",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PLAIN_VALUE_LENGTH)
  plainValue?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "引用的用户凭据 ID（仅 valueKind=credential_ref 时必填，指向 user_credentials.id）",
  })
  @IsOptional()
  @IsUuidShape()
  credentialId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_DESCRIPTION_LENGTH,
    description: "配置键用途说明（用于界面展示与 Prompt 安全摘要，≤ 240 字符）",
    example: "ERP 业务系统基础地址",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DESCRIPTION_LENGTH)
  description?: string | null;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用该绑定（停用后运行时不会注入）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 服务层 `upsertBinding` 入参（合并路由 `:envKey` 与请求体）。 */
export interface UpsertEmployeeEnvBindingInput {
  envKey: string;
  valueKind: EmployeeEnvValueKind;
  plainValue?: string | null;
  credentialId?: string | null;
  description?: string | null;
  enabled?: boolean;
}

/** 凭据引用安全视图：仅含凭据元数据与有效性结论，绝不含任何明文或密文载荷。 */
export class EmployeeEnvBindingCredentialViewDto {
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "引用的 user_credentials.id（底层凭据被删除时为 null）",
  })
  id: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "规范化凭据引用标识（ref:user_credential:<id>）",
    example: "ref:user_credential:00000000-0000-0000-0000-000000000000",
  })
  ref: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "凭据提供方键（如 jira / erp / openai）",
  })
  providerKey: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "凭据展示名称（label）",
  })
  label: string | null;

  @ApiPropertyOptional({
    enum: CREDENTIAL_KINDS,
    nullable: true,
    description: "凭据形态：oauth2 / api_key / basic",
  })
  kind: CredentialKind | null;

  @ApiProperty({
    enum: CREDENTIAL_REF_STATUSES,
    description:
      "凭据实时状态：active / revoked / expired / refresh_failed / missing",
  })
  status: CredentialRefStatus;

  @ApiProperty({
    description: "关联凭据当前是否有效（仅 status === 'active' 为 true）",
  })
  valid: boolean;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "凭据过期时间",
  })
  expiresAt: Date | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "凭据撤销时间",
  })
  revokedAt: Date | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "凭据当前版本号",
  })
  version: number | null;
}

/** 单条环境变量绑定的安全视图（`credential_ref` 绝不返回任何明文值）。 */
export class EmployeeEnvBindingViewDto {
  @ApiProperty({ format: "uuid", description: "绑定记录 ID" })
  id: string;

  @ApiProperty({ format: "uuid", description: "所属数字员工 ID" })
  employeeId: string;

  @ApiProperty({ description: "环境变量键名", example: "ERP_API_BASE_URL" })
  envKey: string;

  @ApiProperty({
    enum: EMPLOYEE_ENV_VALUE_KINDS,
    description: "值类型：plain_config / credential_ref",
  })
  valueKind: EmployeeEnvValueKind;

  @ApiPropertyOptional({
    nullable: true,
    description: "非敏感明文配置值；credential_ref 恒为 null",
  })
  plainValue: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联用户凭据 ID；plain_config 恒为 null",
  })
  credentialId: string | null;

  @ApiPropertyOptional({
    type: () => EmployeeEnvBindingCredentialViewDto,
    nullable: true,
    description:
      "凭据安全视图（仅 credential_ref 返回名称/状态/是否有效，绝不含明文）",
  })
  credential: EmployeeEnvBindingCredentialViewDto | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "用途说明",
  })
  description: string | null;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiProperty({
    description:
      "运行时是否生效（enabled 且 plain_config 有值或关联凭据 valid）",
  })
  effective: boolean;

  @ApiProperty({ description: "创建者用户 ID" })
  createdBy: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "最近修改者用户 ID",
  })
  updatedBy: number | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** `GET /employees/:employeeId/env-bindings` 安全列表响应。 */
export class EmployeeEnvBindingListDto {
  @ApiProperty({ format: "uuid", description: "数字员工 ID" })
  employeeId: string;

  @ApiProperty({ type: [EmployeeEnvBindingViewDto] })
  items: EmployeeEnvBindingViewDto[];

  @ApiProperty({ description: "绑定总数" })
  total: number;
}

/** `DELETE /employees/:employeeId/env-bindings/:envKey` 删除响应。 */
export class RemoveEmployeeEnvBindingResultDto {
  @ApiProperty({ format: "uuid", description: "数字员工 ID" })
  employeeId: string;

  @ApiProperty({ description: "已删除的环境变量键名" })
  envKey: string;

  @ApiProperty({ description: "是否已删除" })
  removed: boolean;
}

/** Prompt 安全摘要项：仅键名、类型与用途说明，不含任何值或凭据详情。 */
export interface PromptEnvKeySummaryItem {
  readonly envKey: string;
  readonly valueKind: EmployeeEnvValueKind;
  readonly description: string | null;
}

/** `resolveSafeSummaryForPrompt` 返回值：供员工运行时 Prompt 感知可用配置键。 */
export interface PromptEnvSummaryResult {
  readonly employeeId: string;
  readonly keys: PromptEnvKeySummaryItem[];
  readonly promptBlock: string;
}

/** 运行时解析出的单条有效凭据引用（下游按需经 UserCredentialsService.resolveForSubject 换取秘密）。 */
export interface RuntimeCredentialRefBinding {
  readonly envKey: string;
  readonly credentialId: string;
  readonly ref: string;
  readonly providerKey: string;
  readonly label: string;
  readonly kind: CredentialKind;
  readonly version: number;
  readonly expiresAt: Date | null;
  readonly hasEmployeeGrant: boolean;
}

export type SkippedCredentialReason = Exclude<CredentialRefStatus, "active">;

/** 运行时因关联凭据失效而被自动跳过的绑定记录。 */
export interface SkippedRuntimeEnvBinding {
  readonly envKey: string;
  readonly credentialId: string | null;
  readonly reason: SkippedCredentialReason;
}

/** `resolveRuntimeEnv` 返回值：运行时受控环境变量与有效凭据引用解析端口。 */
export interface ResolvedRuntimeEnvResult {
  readonly employeeId: string;
  /** 仅包含 enabled=true 的非敏感明文配置键值。 */
  readonly plainEnv: Record<string, string>;
  /** 仅包含 enabled=true 且关联凭据未撤销/未过期/未刷新失败的凭据引用。 */
  readonly credentialRefs: Record<string, RuntimeCredentialRefBinding>;
  /** 运行时因关联凭据失效而自动跳过的绑定列表（均已记审计警告）。 */
  readonly skipped: SkippedRuntimeEnvBinding[];
  readonly resolvedAt: Date;
}
