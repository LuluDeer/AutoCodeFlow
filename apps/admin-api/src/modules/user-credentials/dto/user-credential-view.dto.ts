import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * 凭据的**掩码**读面（P0-3 安全边界：「读面永不回传明文与密文，只回掩码 + 元数据」）。
 *
 * 三个字段值得单独解释：
 * - `payloadMasked`：键名保留、值恒为掩码串。用户要能确认「我填过哪几项」，但不能
 *   取回任何一项的值——凭据一旦可回读，它就退化成明文存储。
 * - `expired`：`expiresAt` 已过 的**服务端判定**。前端不自己比时钟（客户端时区/时钟
 *   漂移会让「已过期」显示成「还有 3 分钟」）。
 * - `lastUsedAt`：只由服务端写（解密路径成功后节流更新），请求体里没有这个字段。
 */
export class UserCredentialViewDto {
  @ApiProperty({ description: "凭据行 UUID" })
  id: string;

  @ApiProperty({ description: "提供方键", example: "jira" })
  providerKey: string;

  @ApiProperty({ description: "用户标签", example: "工作账号" })
  label: string;

  @ApiProperty({
    description: "凭据形态",
    enum: ["oauth2", "api_key", "basic"],
  })
  kind: string;

  @ApiProperty({
    description: "逐叶子掩码（值恒为掩码串，永不回传明文或密文）",
    type: "object",
    additionalProperties: { type: "string" },
    example: { username: "******", password: "******" },
  })
  payloadMasked: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "提供方侧的范围元数据",
    type: [String],
    nullable: true,
  })
  scopes: string[] | null;

  @ApiPropertyOptional({
    description: "过期时刻（未设置 = null）",
    type: String,
    format: "date-time",
    nullable: true,
  })
  expiresAt: Date | null;

  @ApiProperty({ description: "服务端判定的「已过期」结论" })
  expired: boolean;

  @ApiProperty({
    description:
      "刷新状态：none / ok / failed（failed 时拒绝解密，不降级用旧令牌）",
    enum: ["none", "ok", "failed"],
  })
  refreshState: string;

  @ApiProperty({ description: "版本号（轮换/撤销各自 +1，派生票据据此失效）" })
  version: number;

  @ApiPropertyOptional({
    description: "撤销时刻（终态；null = 未撤销）",
    type: String,
    format: "date-time",
    nullable: true,
  })
  revokedAt: Date | null;

  @ApiPropertyOptional({
    description: "撤销原因（已脱敏）",
    type: String,
    nullable: true,
  })
  revokeReason: string | null;

  @ApiPropertyOptional({
    description: "最近一次被服务端解密使用的主机时刻（仅服务端写）",
    type: String,
    format: "date-time",
    nullable: true,
  })
  lastUsedAt: Date | null;

  @ApiProperty({ description: "创建时刻", type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({
    description: "最后更新时刻",
    type: String,
    format: "date-time",
  })
  updatedAt: Date;
}

/** 分页信封（与全仓 `paginate` 同形：`list`/`items` 双键并存）。 */
export class UserCredentialPageDto {
  @ApiProperty({ type: [UserCredentialViewDto] })
  list: UserCredentialViewDto[];

  @ApiProperty({ type: [UserCredentialViewDto] })
  items: UserCredentialViewDto[];

  @ApiProperty({ description: "总行数（本人可见范围）" })
  total: number;

  @ApiProperty({ description: "当前页（1 基）" })
  page: number;

  @ApiProperty({ description: "每页行数" })
  pageSize: number;

  @ApiProperty({ description: "总页数" })
  totalPages: number;
}

/** 授权行的读面。 */
export class CredentialGrantViewDto {
  @ApiProperty({ description: "授权行 UUID" })
  id: string;

  @ApiProperty({ description: "凭据行 UUID" })
  credentialId: string;

  @ApiProperty({
    description: "主体类型",
    enum: ["user", "employee", "agent_session"],
  })
  subjectKind: string;

  @ApiProperty({ description: "主体标识" })
  subjectId: string;

  @ApiProperty({
    description: "主机白名单（规范化形态 host[:port]）",
    type: [String],
  })
  allow: string[];

  @ApiPropertyOptional({
    description: "授权过期时刻",
    type: String,
    format: "date-time",
    nullable: true,
  })
  expiresAt: Date | null;

  @ApiProperty({ description: "服务端判定的「已过期」结论" })
  expired: boolean;

  @ApiPropertyOptional({
    description: "撤销时刻（终态）",
    type: String,
    format: "date-time",
    nullable: true,
  })
  revokedAt: Date | null;

  @ApiProperty({ description: "创建时刻", type: String, format: "date-time" })
  createdAt: Date;
}

/** 授权记录分页信封（与全仓 `paginate` 同形）。 */
export class CredentialGrantPageDto {
  @ApiProperty({ type: [CredentialGrantViewDto] })
  list: CredentialGrantViewDto[];

  @ApiProperty({ type: [CredentialGrantViewDto] })
  items: CredentialGrantViewDto[];

  @ApiProperty({ description: "授权总行数（含已撤销历史）" })
  total: number;

  @ApiProperty({ description: "当前页（1 基）" })
  page: number;

  @ApiProperty({ description: "每页行数" })
  pageSize: number;

  @ApiProperty({ description: "总页数" })
  totalPages: number;
}
