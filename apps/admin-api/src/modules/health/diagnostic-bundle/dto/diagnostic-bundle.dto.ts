import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import type { DiagnosticRedactionStats } from "../diagnostic-alias-redactor.util";
import type {
  CustomCaCertificateSummary,
  CustomCaValidation,
  ProxyMatchedRule,
  ProxyTargetEvaluation,
  ProxyUrlValidation,
  ProxyValidationIssue,
  ValidateEgressProxyResult,
  ValidateEgressProxySummary,
} from "../egress-proxy-validator.util";

export const DIAGNOSTIC_BUNDLE_FORMAT = "acf-diagnostic-bundle/1" as const;

export const DIAGNOSTIC_BUNDLE_FILE_PATHS = [
  "doctor-report.json",
  "config-shape.json",
  "queue-executors-snapshot.json",
  "provider-mcp-health.json",
  "manifest.json",
] as const;

export type DiagnosticBundleFilePath =
  (typeof DIAGNOSTIC_BUNDLE_FILE_PATHS)[number];

export const DEFAULT_MAX_ITEMS_PER_SECTION = 100;
export const MIN_MAX_ITEMS_PER_SECTION = 1;
export const MAX_ITEMS_PER_SECTION_LIMIT = 200;

/** `POST /api/health/diagnostic-bundle/export` request body (all fields optional). */
export class ExportDiagnosticBundleDto {
  @ApiPropertyOptional({
    description:
      "可选：限定 Doctor 自检项子集（默认执行全部 7 项）；传入无效检查项名时仍由 Doctor 校验返回 400",
    type: [String],
    example: ["infra", "key_pools", "mcp"],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  checks?: string[];

  @ApiPropertyOptional({
    description:
      "可选：单文件快照（执行器、系统配置键、MCP/Provider 行）的最大条数上限（1..200，默认 100）",
    default: DEFAULT_MAX_ITEMS_PER_SECTION,
    minimum: MIN_MAX_ITEMS_PER_SECTION,
    maximum: MAX_ITEMS_PER_SECTION_LIMIT,
    example: 100,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_MAX_ITEMS_PER_SECTION)
  @Max(MAX_ITEMS_PER_SECTION_LIMIT)
  maxItemsPerSection?: number;

  @ApiPropertyOptional({
    description:
      "可选：额外需要跨文件一致别名的敏感串（最多 32 项，每项 ≤512 字符）；仅在本次导出内存中预注册为 [SECRET_XX]，绝不回显、不落盘、不进审计",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(32)
  @MaxLength(512, { each: true })
  extraRedactSecrets?: string[];
}

export class DiagnosticAliasStatsDto implements DiagnosticRedactionStats {
  @ApiProperty({
    description: "跨文件已一致别名的密钥/凭据唯一数量（[SECRET_XX]）",
    example: 2,
  })
  secretsAliased!: number;

  @ApiProperty({
    description: "跨文件已一致别名的 IP 地址唯一数量（[IP_XX]）",
    example: 3,
  })
  ipsAliased!: number;

  @ApiProperty({
    description: "跨文件已一致别名的主机名/内网域名唯一数量（[HOST_XX]）",
    example: 4,
  })
  hostsAliased!: number;

  @ApiProperty({
    description: "跨文件已一致别名的邮箱地址唯一数量（[EMAIL_XX]）",
    example: 1,
  })
  emailsAliased!: number;
}

export class DiagnosticBundleFileDto {
  @ApiProperty({
    enum: [...DIAGNOSTIC_BUNDLE_FILE_PATHS],
    description: "诊断归档内文件逻辑路径",
    example: "doctor-report.json",
  })
  path!: DiagnosticBundleFilePath;

  @ApiProperty({
    description: "该文件规范序 JSON 内容（UTF-8）的 64 位小写 SHA-256 摘要",
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  sha256!: string;

  @ApiProperty({
    description: "该文件规范序 JSON 内容（UTF-8）的字节大小",
    example: 1280,
  })
  bytes!: number;

  @ApiProperty({
    description: "经跨文件一致别名脱敏后的 JSON 文件正文（键序递归排序）",
    type: Object,
  })
  content!: Record<string, unknown>;
}

/** `POST /api/health/diagnostic-bundle/export` response body. */
export class DiagnosticBundleArchiveDto {
  @ApiProperty({
    enum: [DIAGNOSTIC_BUNDLE_FORMAT],
    description: "诊断归档格式版本",
    example: DIAGNOSTIC_BUNDLE_FORMAT,
  })
  format!: typeof DIAGNOSTIC_BUNDLE_FORMAT;

  @ApiProperty({
    description: "诊断归档生成时间（ISO-8601 UTC）",
    example: "2026-12-27T05:00:00.000Z",
  })
  generatedAt!: string;

  @ApiProperty({
    type: DiagnosticAliasStatsDto,
    description: "脱敏别名统计（仅计数，绝不含任何原始敏感值或映射表）",
  })
  aliasStats!: DiagnosticAliasStatsDto;

  @ApiProperty({
    type: [DiagnosticBundleFileDto],
    description:
      "脱敏后的多文件诊断归档（固定顺序：doctor-report.json / config-shape.json / queue-executors-snapshot.json / provider-mcp-health.json / manifest.json）",
  })
  files!: DiagnosticBundleFileDto[];

  @ApiProperty({
    description:
      "整包完整性 SHA-256（对 files 顺序拼接 '<path>:<sha256>' 按换行连接后的 UTF-8 SHA-256）",
    example: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  })
  bundleSha256!: string;
}

/** `POST /api/health/diagnostic-bundle/validate-proxy` request body. */
export class ValidateEgressProxyDto {
  @ApiProperty({
    description:
      "企业出站代理 URL（支持 http://、https://、socks5://、socks5h://；若含 Basic Auth 凭据，绝不在响应或错误中回显）",
    example: "https://proxy.corp.internal:8443",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  proxyUrl!: string;

  @ApiPropertyOptional({
    description:
      "预期应被放行的目标出站 URL 清单（干跑规则与 SSRF 校验，最多 100 条）",
    type: [String],
    example: ["https://api.openai.com/v1", "https://registry.npmjs.org"],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(100)
  @MaxLength(2048, { each: true })
  allowedUrls?: string[];

  @ApiPropertyOptional({
    description:
      "预期应被拦截的目标 URL 清单（如云元数据或受限内网地址，最多 100 条）",
    type: [String],
    example: [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:6379",
    ],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(100)
  @MaxLength(2048, { each: true })
  deniedUrls?: string[];

  @ApiPropertyOptional({
    description:
      "可选：企业自定义根/中间 CA 证书 PEM 文本（仅允许公钥 CERTIFICATE，严禁传入私钥，上限 64KB）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(65536)
  customCaPem?: string;

  @ApiPropertyOptional({
    description:
      "可选：干跑出站姿态的私网放行开关（默认 false；即使为 true，云元数据与 loopback 仍恒拒）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;

  @ApiPropertyOptional({
    description:
      "可选：代理直连绕过清单（NO_PROXY 规则，如 '.corp.internal'、'*.local'、'10.0.0.0/8'，最多 100 条）",
    type: [String],
    example: [".corp.internal", "10.0.0.0/8"],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(100)
  @MaxLength(256, { each: true })
  noProxyHosts?: string[];
}

export class ProxyValidationIssueDto implements ProxyValidationIssue {
  @ApiProperty({
    description: "稳定问题码",
    example: "PROXY_SSRF_METADATA_BLOCKED",
  })
  code!: string;

  @ApiProperty({ enum: ["error", "warn"], description: "严重级别" })
  severity!: "error" | "warn";

  @ApiProperty({
    enum: [
      "proxyUrl",
      "customCaPem",
      "allowedUrls",
      "deniedUrls",
      "noProxyHosts",
    ],
    description: "归属字段",
  })
  field!:
    "proxyUrl" | "customCaPem" | "allowedUrls" | "deniedUrls" | "noProxyHosts";

  @ApiProperty({ description: "不含凭据的脱敏说明文案" })
  message!: string;
}

export class ProxyUrlValidationDto implements ProxyUrlValidation {
  @ApiProperty({ description: "代理 URL 自身是否通过校验" })
  valid!: boolean;

  @ApiProperty({
    description: "剥除 Basic Auth 凭据与查询串后的安全代理地址",
    example: "https://[REDACTED]@proxy.corp.internal:8443",
  })
  sanitizedUrl!: string;

  @ApiProperty({ nullable: true, type: String, example: "https:" })
  protocol!: string | null;

  @ApiProperty({ nullable: true, type: String, example: "proxy.corp.internal" })
  host!: string | null;

  @ApiProperty({ nullable: true, type: Number, example: 8443 })
  port!: number | null;

  @ApiProperty({
    description: "原始 proxyUrl 是否携带了 userinfo 凭据（仅布尔标记）",
  })
  hasCredentials!: boolean;

  @ApiProperty({ nullable: true, type: String, example: "hostname" })
  addressRisk!: string | null;

  @ApiProperty({ description: "是否命中云元数据地址恒拒表" })
  isMetadata!: boolean;

  @ApiProperty({ description: "是否被 SSRF 守卫拒绝" })
  ssrfBlocked!: boolean;
}

export class CustomCaCertificateSummaryDto implements CustomCaCertificateSummary {
  @ApiProperty({ description: "证书在 PEM 链中的序号（从 1 起）", example: 1 })
  index!: number;

  @ApiProperty({ description: "证书 Subject DN（脱敏单行）" })
  subject!: string;

  @ApiProperty({ description: "证书 Issuer DN（脱敏单行）" })
  issuer!: string;

  @ApiProperty({ description: "证书 SHA-256 指纹（64 位小写 hex）" })
  fingerprint256!: string;

  @ApiProperty({ description: "生效时间（ISO-8601 UTC）" })
  validFrom!: string;

  @ApiProperty({ description: "过期时间（ISO-8601 UTC）" })
  validTo!: string;

  @ApiProperty({ description: "Basic Constraints 是否包含 CA:TRUE" })
  isCa!: boolean;

  @ApiProperty({ description: "当前时间是否已过期" })
  expired!: boolean;

  @ApiProperty({ description: "当前时间是否尚未生效" })
  notYetValid!: boolean;
}

export class CustomCaValidationDto implements CustomCaValidation {
  @ApiProperty({ description: "是否提供了 customCaPem" })
  provided!: boolean;

  @ApiProperty({ description: "自定义 CA PEM 校验是否通过" })
  valid!: boolean;

  @ApiProperty({ description: "成功解析的 X.509 证书数量", example: 1 })
  certificateCount!: number;

  @ApiProperty({
    type: [CustomCaCertificateSummaryDto],
    description: "逐张解析出的证书元数据摘要",
  })
  certificates!: CustomCaCertificateSummaryDto[];

  @ApiProperty({ type: [String], description: "错误清单（阻断校验）" })
  errors!: string[];

  @ApiProperty({ type: [String], description: "告警清单（非阻断提醒）" })
  warnings!: string[];
}

export class ProxyTargetEvaluationDto implements ProxyTargetEvaluation {
  @ApiProperty({ description: "在输入数组中的下标", example: 0 })
  inputIndex!: number;

  @ApiProperty({ enum: ["allowedUrls", "deniedUrls"], description: "来源清单" })
  list!: "allowedUrls" | "deniedUrls";

  @ApiProperty({ description: "剥除凭据与查询串后的目标 URL" })
  sanitizedUrl!: string;

  @ApiProperty({ nullable: true, type: String })
  host!: string | null;

  @ApiProperty({ nullable: true, type: String })
  protocol!: string | null;

  @ApiProperty({ nullable: true, type: String })
  addressRisk!: string | null;

  @ApiProperty({ description: "是否命中云元数据地址恒拒表" })
  isMetadata!: boolean;

  @ApiProperty({ description: "是否被 SSRF 守卫拦截" })
  ssrfBlocked!: boolean;

  @ApiProperty({ enum: ["allow", "deny"], description: "预期动作" })
  expectedAction!: "allow" | "deny";

  @ApiProperty({ enum: ["allow", "deny"], description: "干跑实际裁决动作" })
  effectiveAction!: "allow" | "deny";

  @ApiProperty({
    enum: ["via_proxy", "direct_bypass", "blocked"],
    description: "干跑路由去向",
  })
  routing!: "via_proxy" | "direct_bypass" | "blocked";

  @ApiProperty({
    enum: [
      "allow_list",
      "explicit_deny_rule",
      "deny_list_conflict",
      "ssrf_metadata_guard",
      "ssrf_address_policy",
      "unsupported_protocol",
      "invalid_url",
    ],
    description: "命中的裁决规则",
  })
  matchedRule!: ProxyMatchedRule;

  @ApiProperty({ description: "实际裁决是否符合预期动作" })
  passed!: boolean;

  @ApiProperty({ description: "裁决原因说明（不含凭据）" })
  reason!: string;
}

export class ValidateEgressProxySummaryDto implements ValidateEgressProxySummary {
  @ApiProperty({ description: "参与干跑求值的目标 URL 总数" })
  totalEvaluated!: number;

  @ApiProperty({ description: "符合预期的目标 URL 数" })
  passed!: number;

  @ApiProperty({ description: "未达预期的目标 URL 数" })
  failed!: number;

  @ApiProperty({ description: "命中 SSRF 守卫拦截的目标 URL 数" })
  ssrfBlocked!: number;

  @ApiProperty({ description: "阻断级错误数量" })
  errorCount!: number;

  @ApiProperty({ description: "非阻断告警数量" })
  warningCount!: number;
}

/** `POST /api/health/diagnostic-bundle/validate-proxy` response body. */
export class ValidateEgressProxyResponseDto implements ValidateEgressProxyResult {
  @ApiProperty({ description: "整体验证是否全部通过（无 error 级问题）" })
  valid!: boolean;

  @ApiProperty({ description: "校验执行时间（ISO-8601 UTC）" })
  checkedAt!: string;

  @ApiProperty({ description: "本次干跑使用的 allowPrivateNetwork 姿态" })
  allowPrivateNetwork!: boolean;

  @ApiProperty({
    type: ProxyUrlValidationDto,
    description: "代理 URL 语法、协议与 SSRF 校验结论",
  })
  proxy!: ProxyUrlValidationDto;

  @ApiProperty({
    type: CustomCaValidationDto,
    description: "自定义 CA PEM 证书结构与有效期校验结论",
  })
  customCa!: CustomCaValidationDto;

  @ApiProperty({
    type: [ProxyTargetEvaluationDto],
    description: "allowedUrls / deniedUrls 逐条干跑求值结果",
  })
  evaluations!: ProxyTargetEvaluationDto[];

  @ApiProperty({
    type: ValidateEgressProxySummaryDto,
    description: "汇总计数",
  })
  summary!: ValidateEgressProxySummaryDto;

  @ApiProperty({
    type: [ProxyValidationIssueDto],
    description: "结构化错误与告警列表（不含任何凭据原文）",
  })
  issues!: ProxyValidationIssueDto[];
}
