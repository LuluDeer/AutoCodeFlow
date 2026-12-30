import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from "class-validator";

export const WORKBENCH_MENTION_KINDS = [
  "task",
  "execution",
  "kb",
  "preset",
  "employee",
] as const;

export type WorkbenchMentionKind = (typeof WORKBENCH_MENTION_KINDS)[number];

export const WORKBENCH_MENTION_SEARCH_KINDS = [
  "all",
  ...WORKBENCH_MENTION_KINDS,
] as const;

export type WorkbenchMentionSearchKind =
  (typeof WORKBENCH_MENTION_SEARCH_KINDS)[number];

export const MENTION_UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class WorkbenchMentionSearchQueryDto {
  @ApiPropertyOptional({
    enum: WORKBENCH_MENTION_SEARCH_KINDS,
    default: "all",
    description: "检索实体范围：all 或单一实体类型",
  })
  @IsOptional()
  @IsIn(WORKBENCH_MENTION_SEARCH_KINDS)
  kind?: WorkbenchMentionSearchKind;

  @ApiPropertyOptional({
    description: "可选检索关键词（留空返回最近/常用实体）",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({
    description: "最大返回条数（1..20，缺省 8；非法值安全回落缺省）",
    example: "8",
  })
  @IsOptional()
  @IsString()
  limit?: string;
}

export class WorkbenchMentionItemDto {
  @ApiProperty({ enum: WORKBENCH_MENTION_KINDS })
  kind: WorkbenchMentionKind;

  @ApiProperty({ description: "业务实体 UUID", format: "uuid" })
  id: string;

  @ApiProperty({ description: "主展示标题" })
  label: string;

  @ApiProperty({
    description: "辅助副标题（状态、目录、描述摘要等）",
    nullable: true,
    type: String,
  })
  subtitle: string | null;

  @ApiProperty({
    description: "角标标签（如 active/failed/internal/sop/L1）",
    nullable: true,
    type: String,
  })
  badge: string | null;

  @ApiProperty({
    description:
      "插入工作台输入框的标准引用 token（如 @exec:ab12cd34、@task:daily-sync）",
    example: "@task:daily-sync",
  })
  insertToken: string;
}

/** R82-X3：单个提及检索源的降级事实（与 search 分面降级同型）。 */
export class WorkbenchMentionDegradationDto {
  @ApiProperty({ enum: WORKBENCH_MENTION_KINDS })
  kind: WorkbenchMentionKind;

  @ApiProperty({
    enum: ["timeout", "source_query_failed"],
    description:
      "降级原因稳定短码（timeout=瞬时超时；source_query_failed=源查询失败）",
  })
  reason: "timeout" | "source_query_failed";

  @ApiProperty({
    enum: ["warning", "degraded"],
    description:
      "严重度：warning=瞬时超时可重试；degraded=源查询失败、结果不完整",
  })
  severity: "warning" | "degraded";

  @ApiProperty({
    enum: ["retry"],
    description: "可执行的修复动作（重跑同一检索）",
  })
  repair: "retry";
}

export class WorkbenchMentionSearchResponseDto {
  @ApiProperty({ type: [WorkbenchMentionItemDto] })
  items: WorkbenchMentionItemDto[];

  @ApiProperty({
    type: [String],
    enum: WORKBENCH_MENTION_KINDS,
    description: "单路查询降级失败的实体类型列表（空数组表示全路正常）",
  })
  degradedKinds: WorkbenchMentionKind[];

  @ApiPropertyOptional({
    type: [WorkbenchMentionDegradationDto],
    description:
      "结构化降级事实（kind/reason/severity/repair）；全路正常时为 []。与 degradedKinds 并存，旧客户端可继续只读 degradedKinds",
  })
  degradations?: WorkbenchMentionDegradationDto[];
}

export class WorkbenchMentionReferenceDto {
  @ApiProperty({ enum: WORKBENCH_MENTION_KINDS })
  @IsIn(WORKBENCH_MENTION_KINDS)
  kind: WorkbenchMentionKind;

  @ApiProperty({ description: "业务实体 UUID", format: "uuid" })
  @IsString()
  @Matches(MENTION_UUID_SHAPE_RE, { message: "id 必须是合法 UUID 形态" })
  id: string;
}

export class ResolveWorkbenchMentionsDto {
  @ApiProperty({
    type: [WorkbenchMentionReferenceDto],
    maxItems: 5,
    description: "待装配上下文的业务实体引用列表（最多 5 条）",
  })
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => WorkbenchMentionReferenceDto)
  references: WorkbenchMentionReferenceDto[];
}

export class ResolvedWorkbenchMentionItemDto {
  @ApiProperty({ enum: WORKBENCH_MENTION_KINDS })
  kind: WorkbenchMentionKind;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  label: string;

  @ApiProperty()
  insertToken: string;

  @ApiProperty({
    description: "已脱敏、有界截断（≤ 1200 字符）的结构化业务摘要",
  })
  summary: string;

  @ApiProperty({ description: "摘要正文是否被有界截断" })
  truncated: boolean;

  @ApiProperty({ description: "是否命中凭据/密钥脱敏规则" })
  redacted: boolean;
}

export class UnresolvedWorkbenchMentionDto {
  @ApiProperty({ enum: WORKBENCH_MENTION_KINDS })
  kind: WorkbenchMentionKind;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: ["not_found_or_forbidden", "query_failed"] })
  reason: "not_found_or_forbidden" | "query_failed";
}

export class ResolveWorkbenchMentionsResponseDto {
  @ApiProperty({
    description:
      "已脱敏并包裹于 <referenced_context> 内的结构化业务上下文块；无解析项时为空串",
  })
  contextBlock: string;

  @ApiProperty({ type: [ResolvedWorkbenchMentionItemDto] })
  items: ResolvedWorkbenchMentionItemDto[];

  @ApiProperty({ type: [UnresolvedWorkbenchMentionDto] })
  unresolved: UnresolvedWorkbenchMentionDto[];
}
