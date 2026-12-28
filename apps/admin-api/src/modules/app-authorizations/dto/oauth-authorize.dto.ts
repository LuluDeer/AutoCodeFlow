import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

/**
 * 同意决策（`POST /api/oauth/authorize`）。
 *
 * ## 为什么 body 用 camelCase 而 GET 用 OAuth 的 snake_case 查询参数
 *
 * GET 是**第三方应用发起的协议入口**（参数名由 OAuth 规范固定），必须逐字用
 * `client_id` / `code_challenge`。POST 是**同意页自己发的站内请求**（浏览器已登录、
 * 由前端构造），按本仓 DTO 惯例用 camelCase——它不对外承诺协议兼容。
 *
 * ## `scopes` 刻意不加 `@ArrayNotEmpty`
 *
 * 空范围必须由 service 以 `OAUTH_SCOPE_DENIED` 拒绝（那是"空集不构成授权"的语义错误），
 * 而不是被 DTO 的 400 `VALIDATION_FAILED` 吃掉——两种 400 对前端意味着不同处置：
 * 前者要求重新理解范围，后者只是表单填错。
 */
export class OAuthAuthorizeDecisionDto {
  @ApiProperty({ description: "接入客户端的公开标识（acfc_ 前缀）" })
  @IsString()
  @IsNotEmpty()
  clientId: string;

  @ApiProperty({
    description: "登记过的回调地址（服务端再逐字节比对一次，不信任前端回传）",
  })
  @IsString()
  @IsNotEmpty()
  redirectUri: string;

  @ApiProperty({
    type: [String],
    description:
      "用户同意的范围词表（必须是已登记的 6 个词之一；空数组或未注册词整请求拒）",
    example: ["task:read", "execution:read"],
  })
  @IsArray()
  @IsString({ each: true })
  scopes: string[];

  @ApiPropertyOptional({
    description: "原样回传给回调地址的 state（防 CSRF 的客户端不透明值）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  state?: string;

  @ApiProperty({
    description:
      "PKCE 摘要（S256 的 base64url 文本，43~128 位）；缺席或非 S256 一律拒",
  })
  @IsString()
  @IsNotEmpty()
  codeChallenge: string;

  @ApiPropertyOptional({
    enum: ["S256"],
    description: "PKCE 变换方法；只接受 S256（`plain` 已从 `OAuth 2.1` 移除）",
  })
  @IsOptional()
  @IsIn(["S256"])
  codeChallengeMethod?: string;

  @ApiProperty({
    enum: ["allow", "deny"],
    description:
      "allow = 同意并签发授权码；deny = 拒绝（回跳带 error=access_denied）",
  })
  @IsIn(["allow", "deny"])
  decision: "allow" | "deny";
}

/** 回跳地址的唯一回传形态：**服务端拼好**的完整 URL（前端只做 location 跳转）。 */
export class OAuthAuthorizeRedirectDto {
  @ApiProperty({
    description:
      "服务端拼好的回调地址（allow: ?code=…&state=…；deny: ?error=access_denied&state=…）",
    example: "https://app.example.com/cb?code=abc123&state=xyz",
  })
  redirectTo: string;
}

/** 同意页上的一个范围词（key 是协议值，label 是中文可解释文案）。 */
export class OAuthConsentScopeDto {
  @ApiProperty({
    description: "范围词（协议值，写库与判定用它）",
    example: "execution:read",
  })
  key: string;

  @ApiProperty({
    description: "中文可解释标签（界面直接显示，前端不维护词表）",
    example: "读我的执行日志",
  })
  label: string;
}

/** 同意页需要的全部信息（`GET /api/oauth/authorize`）。 */
export class OAuthConsentViewDto {
  @ApiProperty({ description: "接入客户端名称（用户能认出的应用名）" })
  appName: string;

  @ApiProperty({ description: "接入客户端公开标识" })
  clientId: string;

  @ApiProperty({ description: "本次请求的回跳地址（已通过逐字节比对）" })
  redirectUri: string;

  @ApiPropertyOptional({ description: "原样回传的 state" })
  state?: string;

  @ApiProperty({
    type: [OAuthConsentScopeDto],
    description: "本次申请的范围（中文标签，前端只渲染不判断）",
  })
  scopes: OAuthConsentScopeDto[];

  @ApiProperty({
    type: [String],
    description:
      "风险提示（最坏情况的人话说明，例如能读执行日志、能以你的名义派活）",
    example: ["能触发你的任务，等同于以你的身份让任务真的跑起来"],
  })
  riskNotes: string[];
}
