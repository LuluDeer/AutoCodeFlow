import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

export const CONTEXT_JSON_PINNED_ITEMS_KEY = "pinnedContextItems";

export const MAX_PINNED_CONTEXT_ITEMS = 20;
export const MAX_PINNED_CONTENT_CHARS = 8_000;
export const MAX_PINNED_LABEL_CHARS = 200;
export const MAX_PINNED_ID_CHARS = 128;

export const DEFAULT_RESERVED_OUTPUT_TOKENS = 4_096;
export const MIN_RESERVED_OUTPUT_TOKENS = 256;
export const MAX_RESERVED_OUTPUT_TOKENS = 65_536;

export const STANDARD_CONTEXT_WINDOWS = [
  32_000, 64_000, 128_000, 200_000,
] as const;

export const MIN_TARGET_WINDOW_TOKENS = 1_024;
export const MAX_TARGET_WINDOW_TOKENS = 2_000_000;
export const MAX_TARGET_WINDOWS_COUNT = 8;
export const MAX_INLINE_PACK_ITEMS = 200;

export const PINNED_CONTEXT_KINDS = [
  "file",
  "fact",
  "step",
  "url",
  "rule",
] as const;
export type PinnedContextKind = (typeof PINNED_CONTEXT_KINDS)[number];

export const PINNED_CONTEXT_PRIORITIES = [
  "critical",
  "high",
  "normal",
] as const;
export type PinnedContextPriority = (typeof PINNED_CONTEXT_PRIORITIES)[number];

export const CONTEXT_PACK_TIERS = [
  "pinned",
  "system",
  "recent_turns",
  "kb_rag",
  "old_tool_outputs",
] as const;
export type ContextPackTier = (typeof CONTEXT_PACK_TIERS)[number];

export const CONTEXT_CONTENT_LAYER_KEYS = [
  "systemPrompt",
  "workspaceRules",
  "toolSchemas",
  "pinnedContext",
  "kbRag",
  "conversationHistory",
  "toolOutputs",
] as const;
export type ContextContentLayerKey =
  (typeof CONTEXT_CONTENT_LAYER_KEYS)[number];

export const CONTEXT_LAYER_KEYS = [
  ...CONTEXT_CONTENT_LAYER_KEYS,
  "reservedOutput",
] as const;
export type ContextLayerKey = (typeof CONTEXT_LAYER_KEYS)[number];

export const PACK_ITEM_STATUSES = ["survive", "truncated", "evicted"] as const;
export type PackItemStatus = (typeof PACK_ITEM_STATUSES)[number];

/** 单条置顶上下文项的输入载荷（用于 PUT pins 与 pack-preview pinsOverride）。 */
export class PinnedContextItemInputDto {
  @ApiProperty({
    description: "置顶项唯一标识（会话内唯一，1–128 字符）",
    example: "pin-arch-constraints",
    maxLength: MAX_PINNED_ID_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PINNED_ID_CHARS)
  id: string;

  @ApiProperty({
    enum: PINNED_CONTEXT_KINDS,
    description: "置顶上下文类别：file | fact | step | url | rule",
    example: "rule",
  })
  @IsString()
  @IsIn(PINNED_CONTEXT_KINDS)
  kind: PinnedContextKind;

  @ApiProperty({
    description: "人类可读标签（1–200 字符，落库前脱敏）",
    example: "生产发布约束",
    maxLength: MAX_PINNED_LABEL_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PINNED_LABEL_CHARS)
  label: string;

  @ApiProperty({
    description: "置顶正文内容（1–8000 字符，落库前经 sanitizeSecrets 脱敏）",
    example: "严禁在未审批情况下重启生产核心节点。",
    maxLength: MAX_PINNED_CONTENT_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PINNED_CONTENT_CHARS)
  content: string;

  @ApiProperty({
    enum: PINNED_CONTEXT_PRIORITIES,
    description: "置顶优先级：critical | high | normal",
    example: "critical",
  })
  @IsString()
  @IsIn(PINNED_CONTEXT_PRIORITIES)
  priority: PinnedContextPriority;
}

/** 已持久化/脱敏的置顶上下文项响应结构。 */
export class PinnedContextItemDto {
  @ApiProperty({ description: "置顶项唯一标识" })
  id: string;

  @ApiProperty({ enum: PINNED_CONTEXT_KINDS, description: "置顶类别" })
  kind: PinnedContextKind;

  @ApiProperty({ description: "已脱敏标签" })
  label: string;

  @ApiProperty({ description: "已脱敏正文内容" })
  content: string;

  @ApiProperty({ enum: PINNED_CONTEXT_PRIORITIES, description: "置顶优先级" })
  priority: PinnedContextPriority;

  @ApiProperty({ description: "服务端估算的 token 体积（含协议开销）" })
  estimatedTokens: number;

  @ApiPropertyOptional({ description: "最后一次更新时间戳（ISO-8601）" })
  updatedAt?: string;
}

/** 分层上下文 token 拆解结果（8 层明细 + 总计）。 */
export class SessionTokenBreakdownDto {
  @ApiProperty({ description: "系统提示词层估算 token" })
  systemPrompt: number;

  @ApiProperty({ description: "工作区/项目规则层估算 token" })
  workspaceRules: number;

  @ApiProperty({ description: "工具 Schema 定义层估算 token" })
  toolSchemas: number;

  @ApiProperty({ description: "置顶上下文层估算 token" })
  pinnedContext: number;

  @ApiProperty({ description: "知识库 / RAG 检索层估算 token" })
  kbRag: number;

  @ApiProperty({ description: "对话历史（user / assistant）层估算 token" })
  conversationHistory: number;

  @ApiProperty({ description: "工具输出层估算 token" })
  toolOutputs: number;

  @ApiProperty({ description: "模型输出预留 token（默认 4096）" })
  reservedOutput: number;

  @ApiProperty({
    description: "全部分层估算 token 总计（精确等于以上 8 层之和）",
  })
  totalEstimatedTokens: number;
}

/** 单条上下文项在目标窗口下的装箱判定结果。 */
export class ContextPackItemDecisionDto {
  @ApiProperty({ description: "条目唯一标识" })
  id: string;

  @ApiProperty({ description: "条目脱敏摘要标签" })
  label: string;

  @ApiProperty({
    enum: CONTEXT_CONTENT_LAYER_KEYS,
    description: "条目所属 token 分层",
  })
  layer: ContextContentLayerKey;

  @ApiProperty({
    enum: CONTEXT_PACK_TIERS,
    description:
      "装箱优先级档位（pinned > system > recent_turns > kb_rag > old_tool_outputs）",
  })
  tier: ContextPackTier;

  @ApiPropertyOptional({
    enum: PINNED_CONTEXT_PRIORITIES,
    description: "置顶项子优先级（仅 pinned 档位携带）",
  })
  priority?: PinnedContextPriority;

  @ApiPropertyOptional({
    enum: PINNED_CONTEXT_KINDS,
    description: "置顶项类别（仅 pinned 档位携带）",
  })
  pinnedKind?: PinnedContextKind;

  @ApiProperty({ description: "条目原始估算 token" })
  estimatedTokens: number;

  @ApiProperty({ description: "实际分配到的 token" })
  allocatedTokens: number;

  @ApiProperty({ description: "因预算截断丢失的 token（仅 truncated > 0）" })
  truncatedTokens: number;

  @ApiProperty({
    enum: PACK_ITEM_STATUSES,
    description: "装箱结果：survive | truncated | evicted",
  })
  status: PackItemStatus;

  @ApiPropertyOptional({
    nullable: true,
    description: "截断或淘汰原因（survive 时为 null）",
  })
  evictionReason: string | null;
}

/** 单个目标上下文窗口下的装箱模拟报告。 */
export class ContextPackingWindowResultDto {
  @ApiProperty({ description: "目标上下文窗口大小（token）", example: 128000 })
  targetWindowTokens: number;

  @ApiProperty({ description: "输出预留 token", example: 4096 })
  reservedOutputTokens: number;

  @ApiProperty({ description: "可供输入上下文分配的有效预算 token" })
  availableBudgetTokens: number;

  @ApiProperty({ description: "全部输入条目请求的估算 token 总和" })
  requestedTokens: number;

  @ApiProperty({ description: "实际装入窗口的输入条目 token 总和" })
  packedTokens: number;

  @ApiProperty({
    description: "窗口实际占用 token（packedTokens + reservedOutputTokens）",
  })
  totalUsedTokens: number;

  @ApiProperty({ description: "剩余可用余量 token（非负）" })
  headroomTokens: number;

  @ApiProperty({
    description: "目标窗口利用率百分比（保留一位小数）",
    example: 64.2,
  })
  utilizationPct: number;

  @ApiProperty({ description: "是否所有条目均完整保留（无截断且无淘汰）" })
  fitsCompletely: boolean;

  @ApiProperty({ description: "完整存活条目数" })
  surviveCount: number;

  @ApiProperty({ description: "部分截断保留条目数" })
  truncatedCount: number;

  @ApiProperty({ description: "被淘汰条目数" })
  evictedCount: number;

  @ApiProperty({ description: "完整存活的置顶条目数" })
  pinnedSurviveCount: number;

  @ApiProperty({ description: "置顶条目总数" })
  pinnedTotalCount: number;

  @ApiProperty({ description: "被淘汰与截断合计缩减的 token 总量" })
  evictedTokens: number;

  @ApiProperty({
    type: [ContextPackItemDecisionDto],
    description: "按装箱优先级顺序排列的逐条判定明细",
  })
  items: ContextPackItemDecisionDto[];
}

/** GET /agent/context-pins/sessions/:sessionId/breakdown 查询参数。 */
export class SessionBreakdownQueryDto {
  @ApiPropertyOptional({
    description: "输出预留 token 数（256–65536，默认 4096）",
    minimum: MIN_RESERVED_OUTPUT_TOKENS,
    maximum: MAX_RESERVED_OUTPUT_TOKENS,
    default: DEFAULT_RESERVED_OUTPUT_TOKENS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_RESERVED_OUTPUT_TOKENS)
  @Max(MAX_RESERVED_OUTPUT_TOKENS)
  reservedOutputTokens?: number;
}

/** GET /agent/context-pins/sessions/:sessionId/breakdown 响应体。 */
export class SessionBreakdownResponseDto {
  @ApiProperty({ format: "uuid", description: "会话唯一编号" })
  sessionId: string;

  @ApiProperty({ description: "会话类型（AgentSessionKind）" })
  sessionKind: string;

  @ApiProperty({ description: "会话步骤总数" })
  stepCount: number;

  @ApiProperty({
    description: "单会话置顶条目上限",
    example: MAX_PINNED_CONTEXT_ITEMS,
  })
  maxPinnedItems: number;

  @ApiProperty({
    description: "单条置顶正文字符上限",
    example: MAX_PINNED_CONTENT_CHARS,
  })
  maxPinnedContentChars: number;

  @ApiProperty({
    type: [PinnedContextItemDto],
    description: "当前会话持久化的置顶上下文列表（已脱敏）",
  })
  pinnedItems: PinnedContextItemDto[];

  @ApiProperty({
    type: SessionTokenBreakdownDto,
    description: "8 层上下文 token 拆解明细",
  })
  breakdown: SessionTokenBreakdownDto;

  @ApiProperty({
    type: [ContextPackingWindowResultDto],
    description: "标准窗口档位（32k / 64k / 128k / 200k）装箱存活汇总",
  })
  windows: ContextPackingWindowResultDto[];

  @ApiPropertyOptional({
    nullable: true,
    description: "可完整容纳当前上下文的最小标准窗口（均不足时为 null）",
  })
  recommendedMinWindowTokens: number | null;
}

/** PUT /agent/context-pins/sessions/:sessionId/pins 请求体。 */
export class UpdateContextPinsDto {
  @ApiProperty({
    type: [PinnedContextItemInputDto],
    description:
      "待原子持久化到 contextJson.pinnedContextItems 的置顶列表（上限 20 项；传空数组清空）",
    maxItems: MAX_PINNED_CONTEXT_ITEMS,
  })
  @IsArray()
  @ArrayMaxSize(MAX_PINNED_CONTEXT_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PinnedContextItemInputDto)
  items: PinnedContextItemInputDto[];

  @ApiPropertyOptional({
    description: "计算返回拆解时使用的输出预留 token（256–65536，默认 4096）",
    minimum: MIN_RESERVED_OUTPUT_TOKENS,
    maximum: MAX_RESERVED_OUTPUT_TOKENS,
    default: DEFAULT_RESERVED_OUTPUT_TOKENS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_RESERVED_OUTPUT_TOKENS)
  @Max(MAX_RESERVED_OUTPUT_TOKENS)
  reservedOutputTokens?: number;
}

/** PUT /agent/context-pins/sessions/:sessionId/pins 响应体。 */
export class UpdateContextPinsResponseDto extends SessionBreakdownResponseDto {
  @ApiProperty({ description: "本次置顶更新的服务器时间戳（ISO-8601）" })
  updatedAt: string;
}

/** POST /agent/context-pins/pack-preview 内联上下文条目输入。 */
export class PackPreviewItemInputDto {
  @ApiProperty({
    description: "条目标识（1–128 字符）",
    maxLength: MAX_PINNED_ID_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PINNED_ID_CHARS)
  id: string;

  @ApiProperty({
    description: "条目可读标签（1–200 字符，输出前脱敏）",
    maxLength: MAX_PINNED_LABEL_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PINNED_LABEL_CHARS)
  label: string;

  @ApiProperty({
    enum: CONTEXT_CONTENT_LAYER_KEYS,
    description: "条目所属上下文分层",
  })
  @IsString()
  @IsIn(CONTEXT_CONTENT_LAYER_KEYS)
  layer: ContextContentLayerKey;

  @ApiProperty({
    enum: CONTEXT_PACK_TIERS,
    description: "条目所属装箱优先级档位",
  })
  @IsString()
  @IsIn(CONTEXT_PACK_TIERS)
  tier: ContextPackTier;

  @ApiProperty({
    description: "条目估算 token 数（非负整数）",
    minimum: 0,
    maximum: MAX_TARGET_WINDOW_TOKENS,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_TARGET_WINDOW_TOKENS)
  estimatedTokens: number;

  @ApiPropertyOptional({
    enum: PINNED_CONTEXT_PRIORITIES,
    description: "可选置顶子优先级（用于 pinned 档位内部排序）",
  })
  @IsOptional()
  @IsString()
  @IsIn(PINNED_CONTEXT_PRIORITIES)
  priority?: PinnedContextPriority;

  @ApiPropertyOptional({
    enum: PINNED_CONTEXT_KINDS,
    description: "可选置顶类别元数据",
  })
  @IsOptional()
  @IsString()
  @IsIn(PINNED_CONTEXT_KINDS)
  pinnedKind?: PinnedContextKind;

  @ApiPropertyOptional({
    description: "是否允许在剩余预算不足整条时截断保留（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  truncatable?: boolean;
}

/** POST /agent/context-pins/pack-preview 请求体。 */
export class PackPreviewDto {
  @ApiPropertyOptional({
    format: "uuid",
    description:
      "可选目标会话 UUID（传值时强制校验读归属并加载其步骤与置顶项）",
  })
  @IsOptional()
  @IsUuidShape()
  sessionId?: string;

  @ApiPropertyOptional({
    type: [PackPreviewItemInputDto],
    description: "可选内联上下文条目列表（最多 200 条；未传 sessionId 时必填）",
    maxItems: MAX_INLINE_PACK_ITEMS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_INLINE_PACK_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PackPreviewItemInputDto)
  items?: PackPreviewItemInputDto[];

  @ApiPropertyOptional({
    type: [PinnedContextItemInputDto],
    description:
      "可选假设置顶覆盖集（仅在传入 sessionId 时用于干跑模拟，不落库，最多 20 条）",
    maxItems: MAX_PINNED_CONTEXT_ITEMS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PINNED_CONTEXT_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PinnedContextItemInputDto)
  pinsOverride?: PinnedContextItemInputDto[];

  @ApiPropertyOptional({
    type: [Number],
    description:
      "待模拟的目标窗口数组（默认 [32000, 64000, 128000, 200000]，最多 8 档）",
    example: [32000, 64000, 128000, 200000],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TARGET_WINDOWS_COUNT)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(MIN_TARGET_WINDOW_TOKENS, { each: true })
  @Max(MAX_TARGET_WINDOW_TOKENS, { each: true })
  targetWindows?: number[];

  @ApiPropertyOptional({
    description: "输出预留 token 数（256–65536，默认 4096）",
    minimum: MIN_RESERVED_OUTPUT_TOKENS,
    maximum: MAX_RESERVED_OUTPUT_TOKENS,
    default: DEFAULT_RESERVED_OUTPUT_TOKENS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_RESERVED_OUTPUT_TOKENS)
  @Max(MAX_RESERVED_OUTPUT_TOKENS)
  reservedOutputTokens?: number;
}

/** POST /agent/context-pins/pack-preview 响应体。 */
export class PackPreviewResponseDto {
  @ApiProperty({
    enum: ["session", "inline", "hybrid"],
    description: "输入来源类型：session | inline | hybrid",
  })
  source: "session" | "inline" | "hybrid";

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "参与模拟的会话编号（纯内联模式为 null）",
  })
  sessionId: string | null;

  @ApiProperty({ description: "本次模拟使用的输出预留 token" })
  reservedOutputTokens: number;

  @ApiProperty({
    type: [Number],
    description: "已升序去重的目标窗口列表",
  })
  targetWindows: number[];

  @ApiProperty({
    type: SessionTokenBreakdownDto,
    description: "输入集合的 8 层 token 拆解",
  })
  breakdown: SessionTokenBreakdownDto;

  @ApiProperty({
    type: [ContextPackingWindowResultDto],
    description: "各目标窗口下的装箱判定详情",
  })
  windows: ContextPackingWindowResultDto[];

  @ApiPropertyOptional({
    nullable: true,
    description: "可完整容纳全部条目的最小目标窗口（均不足时为 null）",
  })
  recommendedMinWindowTokens: number | null;
}
