import { ApiProperty } from "@nestjs/swagger";
import { IsNotEmpty, IsString, MaxLength } from "class-validator";

/**
 * 授权码兑换（`POST /api/oauth/token`）。
 *
 * ## 为什么这里用 snake_case
 *
 * 这是**第三方应用发起的协议入口**（RFC 6749 §4.1.3 固定的字段名），与同意页那种
 * 站内 camelCase body 不同：改名就等于要求每个 OAuth 客户端库改造。两者边界明确：
 * JWT 面用 camelCase，客户端凭据面用协议字段名。
 *
 * ## 为什么不在 DTO 上锁 `grant_type`
 *
 * 本切片只实现授权码模式，但"不认识的 grant_type"应当由 service 以
 * `OAUTH_INVALID_GRANT(unsupported_grant_type)` 拒绝（可读、可审计），而不是被 DTO 的
 * 400 `VALIDATION_FAILED` 挡在管道里——后者让调用方看不出"是字段形状错了还是模式不支持"。
 */
export class OAuthTokenRequestDto {
  @ApiProperty({
    description: "授权模式；本切片只支持 authorization_code",
    example: "authorization_code",
  })
  @IsString()
  @IsNotEmpty()
  grant_type: string;

  @ApiProperty({
    description: "同意后回跳带回的一次性授权码（明文，5 分钟有效，只能用一次）",
  })
  @IsString()
  @IsNotEmpty()
  code: string;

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
      "PKCE code_verifier（43~128 位 unreserved 字符）；服务端算 S256 摘要比对",
  })
  @IsString()
  @IsNotEmpty()
  code_verifier: string;

  @ApiProperty({ description: "与签发时**逐字节相等**的回跳地址" })
  @IsString()
  @IsNotEmpty()
  redirect_uri: string;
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

  @ApiProperty({ description: "有效秒数（900 = 15 分钟，不提供刷新令牌）" })
  expires_in: number;

  @ApiProperty({
    description: "本次令牌实际覆盖的范围（空格分隔，与同意时的范围一致）",
    example: "task:read execution:read",
  })
  scope: string;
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
