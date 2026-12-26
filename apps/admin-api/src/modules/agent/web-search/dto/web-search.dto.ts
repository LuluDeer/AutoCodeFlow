import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import {
  WEB_SEARCH_DEFAULT_MAX_RESULTS,
  WEB_SEARCH_DEFAULT_TIMEOUT_MS,
  WEB_SEARCH_MAX_DOMAINS,
  WEB_SEARCH_MAX_QUERY_CHARS,
  WEB_SEARCH_MAX_REQUEST_DOMAINS,
  WEB_SEARCH_MAX_RESULTS_CAP,
  WEB_SEARCH_MAX_TIMEOUT_MS,
  WEB_SEARCH_MIN_TIMEOUT_MS,
  WEB_SEARCH_PROVIDERS,
  type WebSearchProvider,
} from "../web-search.types";

/**
 * 更新企业受控 Web 检索配置的请求体（`PUT /api/agent/web-search/config`）。
 *
 * 所有字段均可选，未传入的字段沿用已保存值；`apiKey` 传空串或回传掩码时
 * 自动保留原密钥，避免表单回写导致密钥被覆盖（若需清空请传 `clearApiKey: true`）。
 */
export class UpdateWebSearchConfigDto {
  @ApiPropertyOptional({
    description: "是否启用受控 Web 检索（默认 false，需管理员显式开启）",
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "检索引擎类型",
    enum: WEB_SEARCH_PROVIDERS,
    example: "searxng",
  })
  @IsOptional()
  @IsString()
  @IsIn(WEB_SEARCH_PROVIDERS)
  provider?: WebSearchProvider;

  @ApiPropertyOptional({
    description:
      "检索端点 URL（searxng / custom_json 启用时必填；商业检索源可留空使用官方默认地址或填写企业代理网关），保存前强制经过 SSRF 出站校验",
    maxLength: 2048,
    example: "https://searxng.corp.example.com",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  endpointUrl?: string;

  @ApiPropertyOptional({
    description:
      "检索源 API Key；留空或回传掩码值时保留已存储的旧密钥（不覆盖）",
    maxLength: 1024,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  apiKey?: string;

  @ApiPropertyOptional({
    description: "显式清空已保存的 API Key（默认 false）",
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  clearApiKey?: boolean;

  @ApiPropertyOptional({
    description: `单次检索返回结果上限（默认 ${WEB_SEARCH_DEFAULT_MAX_RESULTS}，上限 ${WEB_SEARCH_MAX_RESULTS_CAP}）`,
    minimum: 1,
    maximum: WEB_SEARCH_MAX_RESULTS_CAP,
    example: 5,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(WEB_SEARCH_MAX_RESULTS_CAP)
  maxResults?: number;

  @ApiPropertyOptional({
    description: `单次上游检索超时毫秒数（默认 ${WEB_SEARCH_DEFAULT_TIMEOUT_MS}，范围 ${WEB_SEARCH_MIN_TIMEOUT_MS}..${WEB_SEARCH_MAX_TIMEOUT_MS}）`,
    minimum: WEB_SEARCH_MIN_TIMEOUT_MS,
    maximum: WEB_SEARCH_MAX_TIMEOUT_MS,
    example: 10000,
  })
  @IsOptional()
  @IsInt()
  @Min(WEB_SEARCH_MIN_TIMEOUT_MS)
  @Max(WEB_SEARCH_MAX_TIMEOUT_MS)
  timeoutMs?: number;

  @ApiPropertyOptional({
    description:
      "可选域名白名单（非空时仅允许命中白名单或其子域名的结果，例如 gov.cn / docs.nestjs.com）",
    type: [String],
    maxItems: WEB_SEARCH_MAX_DOMAINS,
    example: ["gov.cn", "docs.nestjs.com"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(WEB_SEARCH_MAX_DOMAINS)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  allowedDomains?: string[];

  @ApiPropertyOptional({
    description: "可选域名黑名单（优先级高于白名单与单次请求过滤，命中即剔除）",
    type: [String],
    maxItems: WEB_SEARCH_MAX_DOMAINS,
    example: ["example-spam.invalid"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(WEB_SEARCH_MAX_DOMAINS)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  blockedDomains?: string[];
}

/** 管理面一键试跑检索请求体（`POST /api/agent/web-search/test`）。 */
export class TestWebSearchDto {
  @ApiProperty({
    description: "测试检索关键词",
    minLength: 1,
    maxLength: WEB_SEARCH_MAX_QUERY_CHARS,
    example: "NestJS security best practices",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(WEB_SEARCH_MAX_QUERY_CHARS)
  query: string;

  @ApiPropertyOptional({
    description: `本次试跑结果上限（1..${WEB_SEARCH_MAX_RESULTS_CAP}）`,
    minimum: 1,
    maximum: WEB_SEARCH_MAX_RESULTS_CAP,
    example: 5,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(WEB_SEARCH_MAX_RESULTS_CAP)
  maxResults?: number;

  @ApiPropertyOptional({
    description: "本次试跑附加的域名收窄列表（受管理员白/黑名单约束）",
    type: [String],
    maxItems: WEB_SEARCH_MAX_REQUEST_DOMAINS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(WEB_SEARCH_MAX_REQUEST_DOMAINS)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  domains?: string[];
}

/** 管理面脱敏配置响应 DTO。 */
export class WebSearchConfigResponseDto {
  @ApiProperty({ description: "是否已启用受控 Web 检索" })
  enabled: boolean;

  @ApiProperty({
    description: "当前检索源类型",
    enum: WEB_SEARCH_PROVIDERS,
  })
  provider: WebSearchProvider;

  @ApiProperty({ description: "已配置的检索端点 URL（商业源默认可为空）" })
  endpointUrl: string;

  @ApiProperty({
    description: "脱敏掩码后的 API Key（未配置为空字符串）",
    example: "tvl***9a8b",
  })
  apiKey: string;

  @ApiProperty({ description: "是否已保存非空 API Key" })
  hasApiKey: boolean;

  @ApiProperty({ description: "单次检索默认返回上限（1..10）" })
  maxResults: number;

  @ApiProperty({ description: "上游检索超时时间（毫秒）" })
  timeoutMs: number;

  @ApiProperty({
    description: "域名白名单（空数组表示不限）",
    type: [String],
  })
  allowedDomains: string[];

  @ApiProperty({
    description: "域名黑名单（命中即剔除）",
    type: [String],
  })
  blockedDomains: string[];
}

/** 单条标准化检索结果（带可点击来源引用）。 */
export class WebSearchResultItemDto {
  @ApiProperty({ description: "已清洗的网页标题" })
  title: string;

  @ApiProperty({
    description: "可点击的来源 URL（已校验 http/https 并脱敏敏感参数）",
  })
  url: string;

  @ApiProperty({ description: "已去除 HTML 与敏感凭据片段的摘要" })
  snippet: string;

  @ApiProperty({ description: "来源主域名（小写）" })
  domain: string;

  @ApiPropertyOptional({ description: "发布时间（若上游提供）" })
  publishedAt?: string;
}

/** 管理面连通性试跑响应 DTO。 */
export class WebSearchTestResponseDto {
  @ApiProperty({ description: "本次试跑是否成功（无降级错误）" })
  ok: boolean;

  @ApiProperty({ description: "本次检索耗时（毫秒）" })
  latencyMs: number;

  @ApiProperty({ description: "当前全局 Web 检索开关状态" })
  enabled: boolean;

  @ApiProperty({ description: "实际执行的检索词" })
  query: string;

  @ApiProperty({
    description: "实际命中的检索源类型",
    enum: WEB_SEARCH_PROVIDERS,
  })
  provider: WebSearchProvider;

  @ApiProperty({
    description: "标准化、已过滤、已脱敏的检索结果列表",
    type: [WebSearchResultItemDto],
  })
  results: WebSearchResultItemDto[];

  @ApiProperty({ description: "结果是否因条数上限或上游分页而被截断" })
  truncated: boolean;

  @ApiPropertyOptional({ description: "降级或失败原因（成功时省略）" })
  degradedReason?: string;
}
