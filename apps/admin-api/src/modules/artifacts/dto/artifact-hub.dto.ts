import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { redactAttachmentText } from "../../agent/attachments/agent-attachments.redactor";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/** 统一交付物中心的三大聚合数据源。 */
export const ARTIFACT_HUB_SOURCES = [
  "task_execution",
  "employee_deliverable",
  "session_attachment",
] as const;

export type ArtifactHubSource = (typeof ARTIFACT_HUB_SOURCES)[number];

/** 列表查询允许的 source 过滤取值（含 all）。 */
export const ARTIFACT_HUB_SOURCE_FILTERS = [
  "all",
  ...ARTIFACT_HUB_SOURCES,
] as const;

export type ArtifactHubSourceFilter =
  (typeof ARTIFACT_HUB_SOURCE_FILTERS)[number];

/** 统一交付物内容格式分类（供筛选、统计与富文本预览分发）。 */
export const ARTIFACT_HUB_FORMATS = [
  "csv",
  "markdown",
  "html",
  "diff",
  "json",
  "code",
  "image",
  "other",
] as const;

export type ArtifactHubFormat = (typeof ARTIFACT_HUB_FORMATS)[number];

export const ARTIFACT_HUB_DEFAULT_PAGE_SIZE = 24;
export const ARTIFACT_HUB_PREVIEW_MIN_BYTES = 1_024;
export const ARTIFACT_HUB_PREVIEW_MAX_BYTES = 262_144;
export const ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES = 262_144;

function trimLower({ value }: { value: unknown }): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

function trimString({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOptionalBool({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true" || value === "1" || value === 1) {
    return true;
  }
  if (value === false || value === "false" || value === "0" || value === 0) {
    return false;
  }
  return value;
}

/**
 * `GET /api/artifacts/hub/stats` 过滤参数（与列表共用权限及范围过滤口径）。
 */
export class ArtifactHubStatsQueryDto {
  @ApiPropertyOptional({
    enum: [...ARTIFACT_HUB_SOURCE_FILTERS],
    default: "all",
    description:
      "按交付物来源筛选：all（全部）、task_execution（任务执行产物）、employee_deliverable（数字员工交付物）、session_attachment（会话持久化附件）",
  })
  @IsOptional()
  @Transform(trimLower)
  @IsIn([...ARTIFACT_HUB_SOURCE_FILTERS])
  source?: ArtifactHubSourceFilter;

  @ApiPropertyOptional({
    maxLength: 100,
    description:
      "文件名 / 路径 / 来源标题关键字（不区分大小写模糊匹配，最长 100 字）",
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({
    enum: [...ARTIFACT_HUB_FORMATS],
    description: "按统一内容格式筛选",
  })
  @IsOptional()
  @Transform(trimLower)
  @IsIn([...ARTIFACT_HUB_FORMATS])
  format?: ArtifactHubFormat;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按数字员工 ID 筛选（非管理员仍受员工授权与会话隔离约束）",
  })
  @IsOptional()
  @Transform(trimString)
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按任务 ID 筛选（仅命中 task_execution 来源）",
  })
  @IsOptional()
  @Transform(trimString)
  @IsUuidShape()
  taskId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description:
      "按会话 ID 筛选（命中 employee_deliverable 与 session_attachment 来源）",
  })
  @IsOptional()
  @Transform(trimString)
  @IsUuidShape()
  sessionId?: string;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      "仅查看本人发起/归属的交付物（管理员启用后同样收窄至本人属主项；支持 true/1）",
  })
  @IsOptional()
  @Transform(parseOptionalBool)
  @IsBoolean()
  mine?: boolean;
}

/**
 * `GET /api/artifacts/hub` 分页聚合查询参数。
 */
export class ArtifactHubListQueryDto extends ArtifactHubStatsQueryDto {
  @ApiPropertyOptional({
    default: 1,
    minimum: 1,
    maximum: 200,
    description: "页码（从 1 开始，默认 1）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  page = 1;

  @ApiPropertyOptional({
    default: ARTIFACT_HUB_DEFAULT_PAGE_SIZE,
    minimum: 1,
    maximum: 100,
    description: "每页条数（默认 24，最大 100）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = ARTIFACT_HUB_DEFAULT_PAGE_SIZE;
}

/**
 * `GET /api/artifacts/hub/preview` 单条安全预览查询参数。
 */
export class ArtifactHubPreviewQueryDto {
  @ApiProperty({
    enum: [...ARTIFACT_HUB_SOURCES],
    description: "交付物来源类型",
  })
  @Transform(trimLower)
  @IsIn([...ARTIFACT_HUB_SOURCES])
  source: ArtifactHubSource;

  @ApiProperty({
    format: "uuid",
    description: "交付物在对应来源表中的主键 UUID",
  })
  @Transform(trimString)
  @IsString()
  @IsUuidShape()
  id: string;

  @ApiPropertyOptional({
    default: ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES,
    minimum: ARTIFACT_HUB_PREVIEW_MIN_BYTES,
    maximum: ARTIFACT_HUB_PREVIEW_MAX_BYTES,
    description:
      "预览最多返回的 UTF-8 字节上限（默认 262144 = 256KB，允许 1024..262144）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(ARTIFACT_HUB_PREVIEW_MIN_BYTES)
  @Max(ARTIFACT_HUB_PREVIEW_MAX_BYTES)
  maxBytes?: number;
}

/** 统一交付物的来源追溯信息。 */
export class UnifiedArtifactProvenanceDto {
  @ApiProperty({
    description: "可读来源标签（如任务名、数字员工名或会话标题）",
  })
  label: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联数字员工 ID（若适用）",
  })
  employeeId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联会话 ID（若适用）",
  })
  sessionId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联任务执行 ID（若适用）",
  })
  executionId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联任务 ID（若适用）",
  })
  taskId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "关联会话轮次序号（数字员工交付物场景）",
  })
  turnSeq?: number | null;

  @ApiProperty({ description: "前端可直达的深链路径" })
  deepLink: string;
}

/** 统一交付物列表条目 DTO。 */
export class UnifiedArtifactItemDto {
  @ApiProperty({
    description: "跨来源全局唯一组合标识（格式：<source>:<id>）",
    example: "task_execution:11111111-1111-4111-8111-111111111111",
  })
  compositeId: string;

  @ApiProperty({
    format: "uuid",
    description: "来源表原始主键 ID（与 source 组合用于调用预览端点）",
  })
  id: string;

  @ApiProperty({
    enum: [...ARTIFACT_HUB_SOURCES],
    description: "交付物数据源",
  })
  source: ArtifactHubSource;

  @ApiProperty({ description: "交付物展示名称（文件名或可读标题）" })
  name: string;

  @ApiProperty({ description: "完整展示路径或文件名" })
  displayPath: string;

  @ApiProperty({
    enum: [...ARTIFACT_HUB_FORMATS],
    description: "统一内容格式分类",
  })
  format: ArtifactHubFormat;

  @ApiProperty({ description: "内容 MIME 类型" })
  mimeType: string;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "文件字节数（未落盘文件字节的数字员工变更元数据为 null）",
  })
  sizeBytes: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "内容 SHA-256 或变更后内容哈希（缺失时为 null）",
  })
  sha256: string | null;

  @ApiProperty({
    type: UnifiedArtifactProvenanceDto,
    description: "来源追溯上下文与前端深链",
  })
  provenance: UnifiedArtifactProvenanceDto;

  @ApiProperty({ description: "是否支持在统一预览抽屉中直接预览" })
  previewable: boolean;

  @ApiProperty({
    format: "date-time",
    description: "交付物创建时间（ISO-8601）",
  })
  createdAt: string;
}

/** `GET /api/artifacts/hub` 分页聚合响应信封。 */
export class ArtifactHubListResponseDto {
  @ApiProperty({ type: [UnifiedArtifactItemDto] })
  items: UnifiedArtifactItemDto[];

  @ApiProperty({
    type: [UnifiedArtifactItemDto],
    description: "与 items 同构的兼容分页键",
  })
  list: UnifiedArtifactItemDto[];

  @ApiProperty({ description: "当前权限与过滤条件下的全部可见交付物总数" })
  total: number;

  @ApiProperty({ description: "当前页码" })
  page: number;

  @ApiProperty({ description: "每页条数" })
  pageSize: number;

  @ApiProperty({ description: "总页数" })
  totalPages: number;

  @ApiProperty({
    type: [String],
    enum: [...ARTIFACT_HUB_SOURCES],
    description: "因单表缺席或读失败而 fail-open 跳过的来源列表",
  })
  degradedSources: ArtifactHubSource[];
}

/** 按来源汇总计数。 */
export class ArtifactHubSourceCountsDto {
  @ApiProperty({ description: "任务执行产物数量" })
  task_execution: number;

  @ApiProperty({ description: "数字员工交付物数量" })
  employee_deliverable: number;

  @ApiProperty({ description: "会话持久化附件数量" })
  session_attachment: number;
}

/** 按格式汇总计数。 */
export class ArtifactHubFormatCountsDto {
  @ApiProperty({ description: "CSV/TSV 表格数量" })
  csv: number;

  @ApiProperty({ description: "Markdown 文档数量" })
  markdown: number;

  @ApiProperty({ description: "HTML 页面数量" })
  html: number;

  @ApiProperty({ description: "Diff/Patch 差异数量" })
  diff: number;

  @ApiProperty({ description: "JSON 数据数量" })
  json: number;

  @ApiProperty({ description: "源码/配置文件数量" })
  code: number;

  @ApiProperty({ description: "图片/SVG 数量" })
  image: number;

  @ApiProperty({ description: "其他格式数量" })
  other: number;
}

/** `GET /api/artifacts/hub/stats` 实时汇总统计响应 DTO。 */
export class ArtifactHubStatsResponseDto {
  @ApiProperty({ description: "全部可见交付物总数" })
  total: number;

  @ApiProperty({
    type: ArtifactHubSourceCountsDto,
    description: "按来源维度的实时计数",
  })
  bySource: ArtifactHubSourceCountsDto;

  @ApiProperty({
    type: ArtifactHubFormatCountsDto,
    description: "按格式维度的实时计数",
  })
  byFormat: ArtifactHubFormatCountsDto;

  @ApiProperty({
    type: [String],
    enum: [...ARTIFACT_HUB_SOURCES],
    description: "因单表缺席或读失败而 fail-open 跳过的来源列表",
  })
  degradedSources: ArtifactHubSource[];
}

/**
 * `GET /api/artifacts/hub/preview` 安全预览响应信封。
 * 字段形状直接对齐前端 `ArtifactRichViewerProps`（name/mimeType/kind/content/imageUrl/size/truncated）。
 */
export class ArtifactHubPreviewResponseDto {
  @ApiProperty({ description: "跨来源组合 ID（<source>:<id>）" })
  compositeId: string;

  @ApiProperty({ format: "uuid", description: "来源表主键 ID" })
  id: string;

  @ApiProperty({ enum: [...ARTIFACT_HUB_SOURCES], description: "交付物来源" })
  source: ArtifactHubSource;

  @ApiProperty({ description: "产物文件名或展示名" })
  name: string;

  @ApiProperty({ description: "完整路径或文件名" })
  displayPath: string;

  @ApiProperty({ enum: [...ARTIFACT_HUB_FORMATS], description: "统一格式分类" })
  format: ArtifactHubFormat;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      "建议传入 ArtifactRichViewer.formatOverride 的渲染格式（例如员工交付物摘要固定为 markdown）",
  })
  formatOverride?: string | null;

  @ApiProperty({ description: "内容 MIME 类型" })
  mimeType: string;

  @ApiProperty({
    enum: ["text", "image", "binary"],
    description: "预览渲染分类（对齐 ArtifactRichViewer.kind）",
  })
  kind: "text" | "image" | "binary";

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "脱敏且不超过 256KB 的 UTF-8 文本预览内容",
  })
  content: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "图片预览安全 data URL（超过上限或非图片时为 null）",
  })
  imageUrl: string | null;

  @ApiProperty({
    description: "原始大小（字节，对齐 ArtifactRichViewer.size）",
  })
  size: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "原始文件字节数（未落盘文件字节时为 null）",
  })
  sizeBytes: number | null;

  @ApiProperty({ description: "是否因 256KB 预览上限被截断" })
  truncated: boolean;

  @ApiProperty({ description: "预览文本是否触发了敏感凭据脱敏" })
  redacted: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "内容 SHA-256 或变更哈希",
  })
  sha256: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "完整原文件下载地址（相对 /api 路径；不支持下载时为 null）",
  })
  downloadUrl: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "预览补充说明（如大文件截断、元数据摘要或二进制提示）",
  })
  notice: string | null;

  @ApiProperty({
    type: UnifiedArtifactProvenanceDto,
    description: "来源追溯信息",
  })
  provenance: UnifiedArtifactProvenanceDto;

  @ApiProperty({ format: "date-time", description: "创建时间（ISO-8601）" })
  createdAt: string;
}

const HUB_EXT_GROUPS = {
  image: "png jpg jpeg gif webp bmp ico avif svg".split(" "),
  csv: "csv tsv tab".split(" "),
  markdown: "md markdown mdx".split(" "),
  html: "html htm xhtml".split(" "),
  diff: "diff patch".split(" "),
  json: "json jsonl ndjson".split(" "),
  code: "ts tsx js jsx mjs cjs py sh bash zsh go rs java kt c cpp cc h hpp cs rb php sql yaml yml toml ini css scss less xml vue svelte swift scala lua r pl bat ps1".split(
    " ",
  ),
} as const;

const HUB_MIME_GROUPS = {
  csv: "text/csv application/csv text/tab-separated-values text/tsv".split(" "),
  markdown: "text/markdown text/x-markdown".split(" "),
  html: "text/html application/xhtml+xml".split(" "),
  diff: "text/x-diff text/x-patch".split(" "),
  json: "application/json text/json".split(" "),
  code: "application/xml text/xml application/x-sh application/javascript text/javascript application/typescript text/typescript text/x-python application/x-yaml application/yaml text/yaml application/sql text/css".split(
    " ",
  ),
} as const;

const HUB_FORMAT_BY_EXT = new Map<string, ArtifactHubFormat>(
  (
    Object.entries(HUB_EXT_GROUPS) as Array<
      [ArtifactHubFormat, readonly string[]]
    >
  ).flatMap(([f, xs]) => xs.map((x) => [x, f] as const)),
);

const HUB_FORMAT_BY_MIME = new Map<string, ArtifactHubFormat>(
  (
    Object.entries(HUB_MIME_GROUPS) as Array<
      [ArtifactHubFormat, readonly string[]]
    >
  ).flatMap(([f, ms]) => ms.map((m) => [m, f] as const)),
);

const HUB_MIME_BY_EXT: Readonly<Record<string, string>> = Object.fromEntries(
  "png:image/png jpg:image/jpeg jpeg:image/jpeg gif:image/gif webp:image/webp svg:image/svg+xml csv:text/csv tsv:text/tab-separated-values tab:text/tab-separated-values json:application/json jsonl:application/json ndjson:application/json txt:text/plain log:text/plain md:text/markdown markdown:text/markdown mdx:text/markdown html:text/html htm:text/html xhtml:application/xhtml+xml pdf:application/pdf zip:application/zip xml:application/xml ts:text/typescript tsx:text/typescript js:text/javascript jsx:text/javascript py:text/x-python sh:application/x-sh sql:application/sql yaml:application/yaml yml:application/yaml css:text/css diff:text/x-diff patch:text/x-patch xlsx:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    .split(" ")
    .map((p) => {
      const i = p.indexOf(":");
      return [p.slice(0, i), p.slice(i + 1)];
    }),
);

function hubExtOf(name?: string | null): string {
  if (!name) return "";
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1
    ? base.slice(dot + 1).toLowerCase()
    : "";
}

function hubSqlIn(xs: readonly string[]): string {
  return xs.map((v) => `'${v}'`).join(", ");
}

/** 根据文件名与显式 MIME 推导规范 MIME 类型。 */
export function inferArtifactHubMime(
  name: string,
  explicit?: string | null,
  binary = false,
): string {
  const cleaned =
    typeof explicit === "string"
      ? explicit.split(";")[0].trim().toLowerCase()
      : "";
  if (cleaned && cleaned !== "application/octet-stream") return cleaned;
  const mapped = HUB_MIME_BY_EXT[hubExtOf(name)];
  if (mapped) return mapped;
  return binary
    ? "application/octet-stream"
    : cleaned || "application/octet-stream";
}

/** 生成与 `classifyArtifactFormat` 单源一致的 PostgreSQL CASE 表达式。 */
export function buildSqlArtifactFormatExpr(
  nameExpr: string,
  mimeExpr = "''",
  kindExpr = "''",
): string {
  const base = `regexp_replace(COALESCE(${nameExpr}, ''), '^.*[/\\\\]', '')`;
  const ext = `(CASE WHEN position('.' in substring(${base} from 2)) > 0 THEN COALESCE(lower(substring(${base} from '\\.([^.]+)$')), '') ELSE '' END)`;
  return `(CASE
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.image)}) OR (${mimeExpr}) LIKE 'image/%' OR (${kindExpr}) = 'image' THEN 'image'
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.csv)}) OR (${mimeExpr}) IN (${hubSqlIn(HUB_MIME_GROUPS.csv)}) THEN 'csv'
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.markdown)}) OR (${mimeExpr}) IN (${hubSqlIn(HUB_MIME_GROUPS.markdown)}) THEN 'markdown'
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.html)}) OR (${mimeExpr}) IN (${hubSqlIn(HUB_MIME_GROUPS.html)}) THEN 'html'
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.diff)}) OR (${mimeExpr}) IN (${hubSqlIn(HUB_MIME_GROUPS.diff)}) THEN 'diff'
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.json)}) OR (${mimeExpr}) IN (${hubSqlIn(HUB_MIME_GROUPS.json)}) OR (${mimeExpr}) LIKE '%+json' THEN 'json'
    WHEN ${ext} IN (${hubSqlIn(HUB_EXT_GROUPS.code)}) OR (${mimeExpr}) IN (${hubSqlIn(HUB_MIME_GROUPS.code)}) THEN 'code'
    ELSE 'other'
  END)`;
}

/** 统一格式分类纯函数（与 SQL CASE 保持单源一致）。 */
export function classifyArtifactFormat(input: {
  name?: string | null;
  mimeType?: string | null;
  kind?: string | null;
}): ArtifactHubFormat {
  const byExt = HUB_FORMAT_BY_EXT.get(hubExtOf(input.name));
  if (byExt) return byExt;
  const mime =
    typeof input.mimeType === "string"
      ? input.mimeType.split(";")[0].trim().toLowerCase()
      : "";
  if (mime.startsWith("image/") || input.kind === "image") return "image";
  return (
    HUB_FORMAT_BY_MIME.get(mime) ?? (mime.endsWith("+json") ? "json" : "other")
  );
}

/** 按 UTF-8 字节边界安全截断，保证不破坏中文或 emoji 多字节字符。 */
export function truncateUtf8Bytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

/** 候选 PEM 护甲块；是否私钥由共享实现 `sanitizeSecrets` 裁决，不复制规则字面量。 */
const HUB_PEM_BLOCK_CANDIDATE_RE =
  /-----BEGIN [^-]*-----[\s\S]*?-----END [^-]*-----/g;
const HUB_REDACT_CHUNK_CHARS = 1_024;

/** 分块凭据脱敏 + 256KB UTF-8 截断（防超长单行触发正则二次回溯）。 */
export function redactAndBoundArtifactText(
  raw: string,
  capBytes: number,
  sourceSizeBytes?: number,
): { text: string; truncated: boolean; redacted: boolean } {
  const pre = truncateUtf8Bytes(raw, capBytes + 8_192);
  let redacted = false;
  let working = pre.text;
  if (working.includes("PRIVATE KEY-----")) {
    const next = working.replace(HUB_PEM_BLOCK_CANDIDATE_RE, (block) =>
      sanitizeSecrets(block) === "[REDACTED_PEM]"
        ? "[REDACTED_PRIVATE_KEY]"
        : block,
    );
    if (next !== working) redacted = true;
    working = next;
  }
  const cleanPart = (s: string) => {
    const r = redactAttachmentText(s);
    if (r.redacted) redacted = true;
    return r.text;
  };
  const out = working
    .split("\n")
    .map((line) => {
      if (line.length <= HUB_REDACT_CHUNK_CHARS) return cleanPart(line);
      let acc = "";
      for (let i = 0; i < line.length; i += HUB_REDACT_CHUNK_CHARS) {
        acc += cleanPart(line.slice(i, i + HUB_REDACT_CHUNK_CHARS));
      }
      return acc;
    })
    .join("\n");
  const bounded = truncateUtf8Bytes(out, capBytes);
  return {
    text: bounded.text,
    truncated:
      pre.truncated ||
      bounded.truncated ||
      (typeof sourceSizeBytes === "number" && sourceSizeBytes > capBytes),
    redacted,
  };
}
