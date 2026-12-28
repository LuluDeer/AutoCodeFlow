import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  EXECUTOR_CA_CERT_MASK,
  EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS,
  MAX_ALLOW_HOSTS,
  MAX_CA_CERT_BYTES,
  MAX_NO_PROXY_CHARS,
  MAX_PROXY_URL_CHARS,
} from "../executor-network-policy.util";

/**
 * 写入策略请求体（全局与按执行器共用）。
 *
 * 字段语义：
 *  - **不传**（undefined）= 继承 global / 保留原值；
 *  - **显式 null**（proxyUrl / noProxy / caCert）= 清空该敏感值，**不继承** global。
 */
export class UpsertExecutorNetworkPolicyDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_PROXY_URL_CHARS,
    description:
      "代理地址（仅 http/https，禁内嵌凭据）；显式 null 表示不继承全局代理",
  })
  @IsOptional()
  @IsString()
  proxyUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_NO_PROXY_CHARS,
    description: "NO_PROXY 主机串；显式 null 表示不继承全局 NO_PROXY",
  })
  @IsOptional()
  @IsString()
  noProxy?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: `CA 证书 PEM 文本（≤${MAX_CA_CERT_BYTES / 1024}KB）；显式 null 表示不继承全局 CA；读面恒脱敏`,
  })
  @IsOptional()
  @IsString()
  caCert?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ALLOW_HOSTS,
    description: "出网白名单主机名（禁通配符；最多 200 项）",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowHosts?: string[];

  @ApiPropertyOptional({
    default: true,
    description: "是否拒绝私网地址（由执行器侧落实）",
  })
  @IsOptional()
  @IsBoolean()
  denyPrivateNetwork?: boolean;

  @ApiPropertyOptional({ default: true, description: "是否启用该层策略" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** `GET /effective` 查询参数。 */
export class EffectiveExecutorNetworkPolicyQueryDto {
  @ApiPropertyOptional({
    maxLength: 128,
    description: "执行器地址；不传则仅返回全局生效策略",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  executorId?: string;
}

/** 策略视图（`caCert` 脱敏为占位符，不回显完整证书）。 */
export class ExecutorNetworkPolicyViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ["global", "executor"] })
  scope: "global" | "executor";

  @ApiPropertyOptional({ nullable: true })
  executorId: string | null;

  @ApiPropertyOptional({ nullable: true })
  proxyUrl: string | null;

  @ApiPropertyOptional({ nullable: true })
  noProxy: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "已配置证书时返回固定脱敏占位符，不回显完整证书",
    example: EXECUTOR_CA_CERT_MASK,
  })
  caCert: string | null;

  @ApiProperty()
  caCertConfigured: boolean;

  @ApiProperty({ type: [String] })
  allowHosts: string[];

  @ApiProperty()
  denyPrivateNetwork: boolean;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  updatedBy: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 策略列表响应。 */
export class ExecutorNetworkPolicyListDto {
  @ApiProperty({ type: [ExecutorNetworkPolicyViewDto] })
  items: ExecutorNetworkPolicyViewDto[];
}

/** 生效策略预览（`processEnv` 仅含允许透出的白名单键）。 */
export class ExecutorNetworkPolicyEffectiveDto {
  @ApiPropertyOptional({ nullable: true })
  executorId: string | null;

  @ApiProperty({ enum: ["global", "executor", "default"] })
  source: "global" | "executor" | "default";

  @ApiPropertyOptional({ nullable: true })
  proxyUrl: string | null;

  @ApiPropertyOptional({ nullable: true })
  noProxy: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "已配置证书时返回固定脱敏占位符，不回显完整证书",
    example: EXECUTOR_CA_CERT_MASK,
  })
  caCert: string | null;

  @ApiProperty()
  caCertConfigured: boolean;

  @ApiProperty({ type: [String] })
  allowHosts: string[];

  @ApiProperty()
  denyPrivateNetwork: boolean;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({
    type: "object",
    additionalProperties: { type: "string" },
    description: `仅含 ${EXECUTOR_PROCESS_ENV_PASSTHROUGH_KEYS.join("/")} 白名单键（不含证书内容）`,
    example: { HTTP_PROXY: "http://proxy.internal:8080" },
  })
  processEnv: Record<string, string>;
}
