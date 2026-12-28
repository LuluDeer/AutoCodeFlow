import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  ACTIVE_RECALL_DEFAULT_MAX_CITATIONS,
  ACTIVE_RECALL_DEFAULT_OVERLAP_THRESHOLD,
  ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
  ACTIVE_RECALL_MAX_CITATIONS,
  ACTIVE_RECALL_MAX_OVERLAP_THRESHOLD,
  ACTIVE_RECALL_MIN_CAPSULE_TOKENS,
  ACTIVE_RECALL_MIN_OVERLAP_THRESHOLD,
  ACTIVE_RECALL_SOURCES,
  type ActiveRecallDecision,
  type ActiveRecallReason,
  type ActiveRecallSource,
} from "../active-memory-recall.types";

export class ActiveMemoryRecallPreviewRequestDto {
  @ApiProperty({
    description: "当前用户发言文本（用于零 LLM 召回意图检测与关键词检索）",
    example: "上周我们之前决定的 Redis 限流绕过方案是什么？",
    maxLength: 4000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  userMessage: string;

  @ApiPropertyOptional({
    description: "浅层平面记忆重叠度分数（0..1）；低于阈值才触发深度召回",
    default: 0,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  flatOverlapScore?: number;

  @ApiPropertyOptional({
    description:
      "回合类型：仅有人值守交互回合（chat / employee_chat）允许升级深度召回；cron / ops_watch / employee_run / task_trigger / headless / subagent 跳过",
    default: "chat",
    example: "chat",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  turnKind?: string;

  @ApiPropertyOptional({
    description: "可选数字员工 UUID；传入时收窄 memory 表召回范围至该员工",
    format: "uuid",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    description: "触发深度召回的平面重叠度上限阈值（默认 0.35）",
    default: ACTIVE_RECALL_DEFAULT_OVERLAP_THRESHOLD,
    minimum: ACTIVE_RECALL_MIN_OVERLAP_THRESHOLD,
    maximum: ACTIVE_RECALL_MAX_OVERLAP_THRESHOLD,
  })
  @IsOptional()
  @IsNumber()
  @Min(ACTIVE_RECALL_MIN_OVERLAP_THRESHOLD)
  @Max(ACTIVE_RECALL_MAX_OVERLAP_THRESHOLD)
  overlapThreshold?: number;

  @ApiPropertyOptional({
    description:
      "返回 <active-memory-capsule> 的最大估算 token 上限（硬封顶 500）",
    default: ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
    minimum: ACTIVE_RECALL_MIN_CAPSULE_TOKENS,
    maximum: ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
  })
  @IsOptional()
  @IsInt()
  @Min(ACTIVE_RECALL_MIN_CAPSULE_TOKENS)
  @Max(ACTIVE_RECALL_MAX_CAPSULE_TOKENS)
  maxCapsuleTokens?: number;

  @ApiPropertyOptional({
    description: "返回引用条数上限（默认 6，最多 12）",
    default: ACTIVE_RECALL_DEFAULT_MAX_CITATIONS,
    minimum: 1,
    maximum: ACTIVE_RECALL_MAX_CITATIONS,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(ACTIVE_RECALL_MAX_CITATIONS)
  maxCitations?: number;
}

export class ActiveRecallCitationDto {
  @ApiProperty({ enum: ACTIVE_RECALL_SOURCES })
  source: ActiveRecallSource;

  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  snippet: string;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  updatedAt: string | null;

  @ApiProperty({ minimum: 0, maximum: 1 })
  score: number;

  @ApiProperty({
    description: "是否因机密/敏感密级被脱敏遮蔽原文",
  })
  redacted: boolean;

  @ApiPropertyOptional({
    description:
      "原始敏感级标签（如 public / internal / confidential / sensitive）",
  })
  sensitivity?: string;
}

export class ActiveMemoryRecallPreviewResponseDto {
  @ApiProperty({ enum: ["skip", "escalate"] })
  decision: ActiveRecallDecision;

  @ApiProperty({
    enum: [
      "deep_recall_triggered",
      "non_interactive_turn",
      "no_recall_intent_signals",
      "flat_overlap_sufficient",
      "empty_message",
    ],
  })
  reason: ActiveRecallReason;

  @ApiProperty({ type: [String] })
  intentSignals: string[];

  @ApiProperty({ minimum: 0 })
  latencyMs: number;

  @ApiProperty({ minimum: 0, maximum: ACTIVE_RECALL_MAX_CAPSULE_TOKENS })
  capsuleTokens: number;

  @ApiProperty({
    description:
      "触发升级且命中引用时返回严格封顶的 <active-memory-capsule> XML，否则为空串",
  })
  capsuleText: string;

  @ApiProperty({ type: [ActiveRecallCitationDto] })
  citations: ActiveRecallCitationDto[];

  @ApiProperty()
  overlapThreshold: number;

  @ApiProperty()
  flatOverlapScore: number;

  @ApiProperty()
  turnKind: string;

  @ApiProperty()
  maxCapsuleTokens: number;

  @ApiProperty({
    enum: ACTIVE_RECALL_SOURCES,
    isArray: true,
    description: "只读查询中因缺表或只读异常降级（fail-open）的数据源",
  })
  degradedSources: ActiveRecallSource[];
}
