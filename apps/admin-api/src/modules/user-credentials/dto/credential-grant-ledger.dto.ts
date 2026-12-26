import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  CREDENTIAL_KINDS,
  type CredentialKind,
} from "../entities/user-credential.entity";
import {
  GRANT_SUBJECT_KINDS,
  type GrantSubjectKind,
} from "../entities/credential-grant.entity";

/** 台账授权条目的到期/生效状态枚举（只读数组 + 联合类型收口）。 */
export const CREDENTIAL_EXPIRY_STATES = [
  "active",
  "expiring_soon",
  "expired",
  "revoked",
] as const;

export type CredentialGrantExpiryState =
  (typeof CREDENTIAL_EXPIRY_STATES)[number];

/** 临期提醒严重度分档（≤3 天 critical，≤7 天 high，其余 medium）。 */
export const CREDENTIAL_ALERT_SEVERITIES = [
  "critical",
  "high",
  "medium",
] as const;

export type CredentialAlertSeverity =
  (typeof CREDENTIAL_ALERT_SEVERITIES)[number];

/** 凭据授权台账查询参数。 */
export class CredentialGrantLedgerQueryDto {
  @ApiPropertyOptional({
    description: "按数字员工 UUID 过滤授权记录（仅匹配 subjectKind=employee）",
    maxLength: 128,
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === "string" ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(128)
  employeeId?: string;

  @ApiPropertyOptional({
    description:
      "按授权到期状态过滤：active / expiring_soon（30 天内到期）/ expired / revoked",
    enum: [...CREDENTIAL_EXPIRY_STATES],
  })
  @IsOptional()
  @IsIn(CREDENTIAL_EXPIRY_STATES)
  status?: CredentialGrantExpiryState;

  @ApiPropertyOptional({
    description: "仅查看未来 N 天内即将到期的有效授权（1–365 天）",
    minimum: 1,
    maximum: 365,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  expiringWithinDays?: number;

  @ApiPropertyOptional({
    description:
      "关键字模糊搜索（匹配凭据名、providerKey、员工名/主体 ID、白名单主机）",
    maxLength: 128,
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === "string" ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(128)
  search?: string;
}

/** 临期凭据与授权巡检查询参数。 */
export class CredentialExpiringQueryDto {
  @ApiPropertyOptional({
    description: "临期预警窗口天数（默认 14 天，范围 1–365）",
    default: 14,
    minimum: 1,
    maximum: 365,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  withinDays = 14;
}

/** 按 grantId 快捷撤销授权的可选请求体。 */
export class RevokeGrantByIdBodyDto {
  @ApiPropertyOptional({
    description: "撤销原因（可选；入审计前经脱敏处理，最长 200 字）",
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** 授权台账单行视图（永不含明文或密文信封）。 */
export class CredentialGrantLedgerItemDto {
  @ApiProperty({ description: "授权行 UUID" })
  grantId: string;

  @ApiProperty({ description: "凭据行 UUID" })
  credentialId: string;

  @ApiProperty({
    description: "凭据展示名（providerKey/label）",
    example: "jira/工作账号",
  })
  credentialName: string;

  @ApiProperty({ description: "提供方键", example: "jira" })
  providerKey: string;

  @ApiProperty({ description: "用户标签", example: "工作账号" })
  credentialLabel: string;

  @ApiProperty({
    description: "凭据形态",
    enum: [...CREDENTIAL_KINDS],
  })
  credentialKind: CredentialKind;

  @ApiProperty({ description: "凭据属主用户 ID" })
  ownerUserId: number;

  @ApiProperty({ description: "凭据版本号（轮换/撤销递增）" })
  version: number;

  @ApiProperty({
    description: "脱敏预览（仅键名 + 固定掩码，永不回传明文或密文）",
    example: "username: ******, password: ******",
  })
  maskedPreview: string;

  @ApiProperty({
    description: "被授权主体类型",
    enum: [...GRANT_SUBJECT_KINDS],
  })
  granteeType: GrantSubjectKind;

  @ApiProperty({
    description: "被授权主体标识（员工 UUID / 用户 ID / 会话 UUID）",
  })
  granteeId: string;

  @ApiPropertyOptional({
    description: "被授权主体名称（数字员工自动关联名称；不可查时为 null）",
    type: String,
    nullable: true,
  })
  granteeName: string | null;

  @ApiProperty({
    description: "允许访问的主机白名单（规范化形态 host[:port]）",
    type: [String],
  })
  hostAllowlist: string[];

  @ApiPropertyOptional({
    description:
      "生效截止时刻（取授权与凭据两者中更早的过期时刻；均未设则为 null）",
    type: String,
    format: "date-time",
    nullable: true,
  })
  expiresAt: Date | null;

  @ApiPropertyOptional({
    description: "距离到期的剩余天数（未设截止时刻为 null；已过期为 0 或负数）",
    type: Number,
    nullable: true,
  })
  daysUntilExpiry: number | null;

  @ApiProperty({
    description: "到期与生效状态",
    enum: [...CREDENTIAL_EXPIRY_STATES],
  })
  expiryState: CredentialGrantExpiryState;

  @ApiProperty({
    description: "底层凭据是否已超过 90 天未轮换（已撤销凭据恒为 false）",
  })
  rotationOverdue: boolean;

  @ApiPropertyOptional({
    description: "凭据最近一次被解密使用的时刻",
    type: String,
    format: "date-time",
    nullable: true,
  })
  lastUsedAt: Date | null;

  @ApiPropertyOptional({
    description: "授权或凭据的撤销时刻（未撤销为 null）",
    type: String,
    format: "date-time",
    nullable: true,
  })
  revokedAt: Date | null;

  @ApiProperty({
    description: "授权创建时刻",
    type: String,
    format: "date-time",
  })
  createdAt: Date;
}

/** 凭据授权台账汇总指标（按查看者权限作用域全量统计）。 */
export class CredentialGrantLedgerSummaryDto {
  @ApiProperty({ description: "可见范围内的凭据总数" })
  totalCredentials: number;

  @ApiProperty({ description: "生效中授权总数（未撤销且未过期）" })
  totalActiveGrants: number;

  @ApiProperty({ description: "7 天内即将到期的有效授权数" })
  expiringIn7Days: number;

  @ApiProperty({ description: "30 天内即将到期的有效授权数" })
  expiringIn30Days: number;

  @ApiProperty({ description: "已过期但未撤销的授权数" })
  expiredGrants: number;

  @ApiProperty({ description: "超过 90 天未轮换的在用凭据数" })
  rotationOverdueCount: number;
}

/** 凭据授权台账完整响应。 */
export class CredentialGrantLedgerResponseDto {
  @ApiProperty({
    description: "按过滤条件筛选后的授权台账条目",
    type: [CredentialGrantLedgerItemDto],
  })
  items: CredentialGrantLedgerItemDto[];

  @ApiProperty({ description: "筛选后的条目总数" })
  total: number;

  @ApiProperty({
    description: "查看者作用域内的全局概览统计",
    type: CredentialGrantLedgerSummaryDto,
  })
  summary: CredentialGrantLedgerSummaryDto;
}

/** 临期或超期未轮换凭据告警条目。 */
export class ExpiringCredentialAlertItemDto {
  @ApiProperty({ description: "凭据行 UUID" })
  credentialId: string;

  @ApiProperty({ description: "凭据展示名（providerKey/label）" })
  credentialName: string;

  @ApiProperty({ description: "提供方键" })
  providerKey: string;

  @ApiProperty({ description: "用户标签" })
  credentialLabel: string;

  @ApiProperty({
    description: "凭据形态",
    enum: [...CREDENTIAL_KINDS],
  })
  credentialKind: CredentialKind;

  @ApiProperty({ description: "凭据属主用户 ID" })
  ownerUserId: number;

  @ApiProperty({ description: "凭据版本号" })
  version: number;

  @ApiProperty({ description: "脱敏预览（仅键名 + 固定掩码）" })
  maskedPreview: string;

  @ApiPropertyOptional({
    description: "凭据过期时刻",
    type: String,
    format: "date-time",
    nullable: true,
  })
  expiresAt: Date | null;

  @ApiPropertyOptional({
    description: "距离到期的剩余天数",
    type: Number,
    nullable: true,
  })
  daysUntilExpiry: number | null;

  @ApiProperty({
    description: "告警级别（≤3 天 critical，≤7 天 high，其余 medium）",
    enum: [...CREDENTIAL_ALERT_SEVERITIES],
  })
  severity: CredentialAlertSeverity;

  @ApiProperty({ description: "是否超过 90 天未轮换" })
  rotationOverdue: boolean;

  @ApiProperty({ description: "该凭据当前生效中的授权数量" })
  activeGrantCount: number;

  @ApiPropertyOptional({
    description: "最近使用时刻",
    type: String,
    format: "date-time",
    nullable: true,
  })
  lastUsedAt: Date | null;

  @ApiProperty({ description: "创建时刻", type: String, format: "date-time" })
  createdAt: Date;
}

/** 临期凭据与授权预警清单响应。 */
export class CredentialExpiringAlertsResponseDto {
  @ApiProperty({ description: "本次巡检窗口天数", example: 14 })
  withinDays: number;

  @ApiProperty({
    description: "服务端检查时刻",
    type: String,
    format: "date-time",
  })
  checkedAt: Date;

  @ApiProperty({
    description: "窗口内即将到期的凭据清单",
    type: [ExpiringCredentialAlertItemDto],
  })
  credentials: ExpiringCredentialAlertItemDto[];

  @ApiProperty({
    description: "窗口内即将到期的授权清单",
    type: [CredentialGrantLedgerItemDto],
  })
  grants: CredentialGrantLedgerItemDto[];

  @ApiProperty({
    description: "超过 90 天未轮换的在用凭据清单",
    type: [ExpiringCredentialAlertItemDto],
  })
  rotationOverdueCredentials: ExpiringCredentialAlertItemDto[];

  @ApiProperty({ description: "即将到期凭据数" })
  expiringCredentialCount: number;

  @ApiProperty({ description: "即将到期授权数" })
  expiringGrantCount: number;

  @ApiProperty({ description: "超过 90 天未轮换凭据数" })
  rotationOverdueCount: number;
}

/** 按 grantId 快捷撤销授权的结果响应。 */
export class RevokeGrantByIdResponseDto {
  @ApiProperty({ description: "被撤销的授权行 UUID" })
  grantId: string;

  @ApiProperty({ description: "所属凭据行 UUID" })
  credentialId: string;

  @ApiProperty({ description: "是否处于已撤销终态" })
  revoked: boolean;

  @ApiProperty({ description: "调用前是否已被撤销（幂等标识）" })
  alreadyRevoked: boolean;

  @ApiProperty({
    description: "撤销生效时刻",
    type: String,
    format: "date-time",
  })
  revokedAt: Date;
}
