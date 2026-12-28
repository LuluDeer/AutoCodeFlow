import { ApiProperty } from "@nestjs/swagger";
import { IsNotEmpty, IsString, MaxLength, ValidateIf } from "class-validator";

/**
 * 令牌端点请求（`POST /api/oauth/token`）。
 *
 * ## 为什么这里用 snake_case
 *
 * 这是**第三方应用发起的协议入口**（RFC 6749 §4.1.3 / §6 固定的字段名），与同意页那种
 * 站内 camelCase body 不同：改名就等于要求每个 OAuth 客户端库改造。两者边界明确：
 * JWT 面用 camelCase，客户端凭据面用协议字段名。
 *
 * ## 两种 grant_type 的字段条件
 *
 * · `authorization_code`：`code` + `code_verifier` + `redirect_uri` 必填；
 * · `refresh_token`：`refresh_token` 必填，授权码三件套不必传。
 *
 * 条件校验走 `@ValidateIf`：不满足条件的字段整组跳过，避免刷新分支被授权码的
 * `@IsNotEmpty` 挡在管道里。`grant_type` 本身不上 `@IsIn`：不认识的模式由 service
 * 以 `invalid_grant` 拒绝（可读、可审计），而不是被 DTO 的 400 `VALIDATION_FAILED`
 * 挡在管道里。
 */
export class OAuthTokenRequestDto {
  @ApiProperty({
    description:
      "授权模式：authorization_code（授权码兑换）或 refresh_token（轮换刷新）",
    example: "authorization_code",
    enum: ["authorization_code", "refresh_token"],
  })
  @IsString()
  @IsNotEmpty()
  grant_type: string;

  @ApiProperty({
    description:
      "同意后回跳带回的一次性授权码（明文，5 分钟有效，只能用一次）；authorization_code 模式必填",
  })
  @ValidateIf(
    (dto: OAuthTokenRequestDto) => dto.grant_type === "authorization_code",
  )
  @IsString()
  @IsNotEmpty()
  code?: string;

  @ApiProperty({ description: "接入客户端公开标识（acfc_ 前缀）" })
  @IsString()
  @IsNotEmpty()
  client_id: string;

  @ApiProperty({
    description: "接入客户端密钥（acfcs_ 前缀明文，只在本次请求里出现）",
  })
  @IsString()
  @IsNotEmpty()
  client_secret: string;

  @ApiProperty({
    description:
      "PKCE code_verifier（43~128 位 unreserved 字符）；服务端算 S256 摘要比对；authorization_code 模式必填",
  })
  @ValidateIf(
    (dto: OAuthTokenRequestDto) => dto.grant_type === "authorization_code",
  )
  @IsString()
  @IsNotEmpty()
  code_verifier?: string;

  @ApiProperty({
    description:
      "与签发时**逐字节相等**的回跳地址；authorization_code 模式必填",
  })
  @ValidateIf(
    (dto: OAuthTokenRequestDto) => dto.grant_type === "authorization_code",
  )
  @IsString()
  @IsNotEmpty()
  redirect_uri?: string;

  @ApiProperty({
    description:
      "刷新令牌明文（rt_ 前缀）；refresh_token 模式必填，兑换一次即作废并轮换出新令牌",
  })
  @ValidateIf((dto: OAuthTokenRequestDto) => dto.grant_type === "refresh_token")
  @IsString()
  @IsNotEmpty()
  refresh_token?: string;
}

/** 令牌响应（RFC 6749 §5.1 的字段名）。 */
export class OAuthTokenResponseDto {
  @ApiProperty({
    description:
      "不透明访问令牌（aca_ 前缀）；服务端只存 sha256，撤销即失效——**不是**平台 JWT",
  })
  access_token: string;

  @ApiProperty({ description: "令牌类型（固定 Bearer）", example: "Bearer" })
  token_type: string;

  @ApiProperty({ description: "访问令牌有效秒数（900 = 15 分钟）" })
  expires_in: number;

  @ApiProperty({
    description: "本次令牌实际覆盖的范围（空格分隔，与同意时的范围一致）",
    example: "task:read execution:read",
  })
  scope: string;

  @ApiProperty({
    description:
      "不透明刷新令牌（rt_ 前缀）；明文只在本次响应出现，库内只存 sha256；兑换一次即作废并轮换",
  })
  refresh_token: string;

  @ApiProperty({ description: "刷新令牌有效秒数（TTL 天 × 86400，默认 7 天）" })
  refresh_expires_in: number;
}

/**
 * 撤销（`POST /api/oauth/revoke`，RFC 7009 形态）。
 *
 * `authorization_id` 是服务端在同意时分配的授权行标识；响应恒 204，不区分
 * "不存在 / 不属于你 / 已撤销"（否则这个端点就是授权 id 的存在性探针）。
 */
export class OAuthRevokeRequestDto {
  @ApiProperty({ description: "接入客户端公开标识" })
  @IsString()
  @IsNotEmpty()
  client_id: string;

  @ApiProperty({ description: "接入客户端密钥明文" })
  @IsString()
  @IsNotEmpty()
  client_secret: string;

  @ApiProperty({ description: "要撤销的授权行标识（uuid）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  authorization_id: string;
}
