import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from "class-validator";
import {
  CREDENTIAL_KINDS,
  type CredentialKind,
} from "../../entities/user-credential.entity";

/** 凭据当前生命周期状态（派生只读值，不含任何明文/密文载荷）。 */
export const CREDENTIAL_IMPACT_STATUSES = [
  "active",
  "revoked",
  "expired",
  "refresh_failed",
] as const;

export type CredentialImpactStatus =
  (typeof CREDENTIAL_IMPACT_STATUSES)[number];

/** 凭据轮换/撤销影响面风险等级。 */
export const CREDENTIAL_IMPACT_RISK_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
] as const;

export type CredentialImpactRiskLevel =
  (typeof CREDENTIAL_IMPACT_RISK_LEVELS)[number];

/** 影响面各并行聚合段短码（降级时写入 `degradedSections`）。 */
export const CREDENTIAL_IMPACT_SECTIONS = {
  employeeEnvBindings: "employee_env_bindings",
  activeGrants: "active_grants",
  mcpServers: "mcp_servers",
} as const;

/** 受影响的数字员工环境变量绑定条目。 */
export class CredentialImpactEnvBindingDto {
  @ApiProperty({
    format: "uuid",
    description: "绑定该凭据的数字员工 UUID",
  })
  @IsString()
  employeeId: string;

  @ApiProperty({
    description: "数字员工名称（员工被清理时回退为 employeeId）",
  })
  @IsString()
  employeeName: string;

  @ApiProperty({
    description: "受控环境变量键名（如 ERP_API_TOKEN）",
  })
  @IsString()
  envKey: string;

  @ApiProperty({
    description: "该环境变量绑定当前是否启用",
  })
  @IsBoolean()
  enabled: boolean;
}

/** 受影响的生效中凭据授权条目。 */
export class CredentialImpactGrantDto {
  @ApiProperty({
    format: "uuid",
    description: "授权记录 UUID（credential_grants.id）",
  })
  @IsString()
  grantId: string;

  @ApiProperty({
    description: "受权主体标识（数字员工 UUID；非员工主体为对应 subjectId）",
  })
  @IsString()
  employeeId: string;

  @ApiProperty({
    description: "受权数字员工名称（非员工主体格式化为 subjectKind:subjectId）",
  })
  @IsString()
  employeeName: string;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "授权过期时间（ISO 8601；null 表示无独立过期时间）",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt: string | null;
}

/** 受影响的外部 MCP 服务器条目。 */
export class CredentialImpactMcpServerDto {
  @ApiProperty({
    format: "uuid",
    description: "外部 MCP 服务器 UUID（mcp_client_servers.id）",
  })
  @IsString()
  serverId: string;

  @ApiProperty({
    description: "外部 MCP 服务器名称",
  })
  @IsString()
  name: string;

  @ApiProperty({
    description: "该 MCP 服务器当前是否启用",
  })
  @IsBoolean()
  enabled: boolean;
}

/** `GET /api/user-credentials/:id/impact` 凭据轮换/撤销影响面预检响应。 */
export class CredentialImpactResponseDto {
  @ApiProperty({
    format: "uuid",
    description: "被预检的用户凭据 UUID",
  })
  @IsString()
  credentialId: string;

  @ApiProperty({
    description: "凭据展示名称（providerKey/label）",
    example: "jira/prod-bot",
  })
  @IsString()
  name: string;

  @ApiProperty({
    enum: [...CREDENTIAL_KINDS],
    description: "凭据形态：oauth2 / api_key / basic",
  })
  @IsIn(CREDENTIAL_KINDS)
  kind: CredentialKind;

  @ApiProperty({
    enum: [...CREDENTIAL_IMPACT_STATUSES],
    description: "凭据当前状态：active / revoked / expired / refresh_failed",
  })
  @IsIn(CREDENTIAL_IMPACT_STATUSES)
  status: CredentialImpactStatus;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "凭据过期时间（ISO 8601；null 表示不过期）",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt: string | null;

  @ApiProperty({
    enum: [...CREDENTIAL_IMPACT_RISK_LEVELS],
    description: "综合影响面风险等级：none / low / medium / high",
  })
  @IsIn(CREDENTIAL_IMPACT_RISK_LEVELS)
  riskLevel: CredentialImpactRiskLevel;

  @ApiProperty({
    minimum: 0,
    description:
      "已识别的总引用数（employeeEnvBindings + activeGrants + mcpServers）",
  })
  @IsInt()
  @Min(0)
  totalReferences: number;

  @ApiProperty({
    type: () => [CredentialImpactEnvBindingDto],
    description: "引用该凭据的数字员工环境变量绑定列表",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CredentialImpactEnvBindingDto)
  employeeEnvBindings: CredentialImpactEnvBindingDto[];

  @ApiProperty({
    type: () => [CredentialImpactGrantDto],
    description: "当前仍生效（未撤销且未过期）的凭据授权列表",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CredentialImpactGrantDto)
  activeGrants: CredentialImpactGrantDto[];

  @ApiProperty({
    type: () => [CredentialImpactMcpServerDto],
    description: "绑定该凭据的外部 MCP 服务器列表",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CredentialImpactMcpServerDto)
  mcpServers: CredentialImpactMcpServerDto[];

  @ApiProperty({
    type: [String],
    description: "中文变更前核查清单（按实际引用面动态生成）",
  })
  @IsArray()
  @IsString({ each: true })
  checklistZh: string[];

  @ApiProperty({
    type: [String],
    description: "英文变更前核查清单（与 checklistZh 一一对应）",
  })
  @IsArray()
  @IsString({ each: true })
  checklistEn: string[];

  @ApiProperty({
    type: [String],
    description:
      "发生 fail-open 降级的聚合段短码列表（正常为空数组；非空表示部分表查询异常）",
  })
  @IsArray()
  @IsString({ each: true })
  degradedSections: string[];
}
