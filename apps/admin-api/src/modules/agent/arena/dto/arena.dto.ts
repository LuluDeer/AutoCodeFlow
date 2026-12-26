import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import {
  ARENA_LANE_KEYS,
  type ArenaLaneKey,
} from "../entities/agent-arena-run.entity";
import {
  ARENA_VOTE_OUTCOMES,
  type ArenaVoteWinnerLane,
} from "../entities/agent-arena-vote.entity";

/** 单路模型对比结果状态。 */
export const ARENA_MODEL_RESULT_STATUSES = ["ok", "error"] as const;
export type ArenaModelResultStatus =
  (typeof ARENA_MODEL_RESULT_STATUSES)[number];

function parseOptionalIntQuery({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
}

function parseOptionalTrimmedString({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 多模型并行对比请求体（POST /api/agent/arena/compare）。 */
export class ArenaCompareRequestDto {
  @ApiProperty({
    description: "待多模型并行对比的用户提示词（1..16000 字符）",
    minLength: 1,
    maxLength: 16000,
    example: "请对比 PostgreSQL 分区表与分库分表在 5 亿行日志场景下的架构取舍",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(16000)
  prompt: string;

  @ApiPropertyOptional({
    description:
      "可选系统提示词（0..8000 字符；若传入 sessionId 且未传本字段，将沿用脱敏后的会话系统提示词）",
    minLength: 0,
    maxLength: 8000,
    example: "你是一名资深后端架构师，请用要点列表给出可落地的工程建议。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  systemPrompt?: string;

  @ApiProperty({
    description:
      "参与并行对比的模型或标准档位别名引用（2..4 个；支持 fast/balanced/reasoning、providerId、provider/model 或 provider/model#variant；服务端去重后仍须为 2..4 个）",
    type: [String],
    minItems: 2,
    maxItems: 4,
    example: ["fast", "balanced"],
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(160, { each: true })
  modelRefs: string[];

  @ApiPropertyOptional({
    description: "可选采样温度覆盖（0..2）",
    minimum: 0,
    maximum: 2,
    example: 0.7,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number;

  @ApiPropertyOptional({
    description: "可选单路最大输出 Token 上限（1..8192）",
    minimum: 1,
    maximum: 8192,
    example: 1024,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8192)
  maxTokens?: number;

  @ApiPropertyOptional({
    description:
      "可选 Agent 会话编号（UUID）；传入后校验属主并将脱敏后的最近若干轮上下文作为历史背景带入，绝不修改原会话",
    format: "uuid",
    example: "11111111-2222-4333-8444-555555555555",
  })
  @IsOptional()
  @IsUUID()
  sessionId?: string;

  @ApiPropertyOptional({
    description:
      "是否开启盲测对比模式（true 时使用加密随机数打乱通道并分配 A/B/C/D 标签，在投票或主动揭晓前隐去模型名、Provider 与成本，防止品牌偏见）",
    default: false,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  blindMode?: boolean;
}

/** 单路模型执行与度量结果。 */
export class ArenaModelResultDto {
  @ApiPropertyOptional({
    description:
      "本路通道标签（按展示顺序分配为 A/B/C/D，投票时以此作为 winnerLane）",
    enum: ARENA_LANE_KEYS,
    example: "A",
  })
  laneKey?: ArenaLaneKey;

  @ApiPropertyOptional({
    description:
      "本路结果当前是否处于盲测遮罩状态（true 时 modelRef 脱敏为 Model A/B/... 且不含 Provider/模型名/费用）",
    example: false,
  })
  blindMasked?: boolean;

  @ApiProperty({
    description:
      "调用方请求的模型或别名引用（盲测未揭晓时脱敏为 Model A / Model B / ...）",
    example: "fast",
  })
  modelRef: string;

  @ApiPropertyOptional({
    description: "解析/实际命中的 Provider ID",
    example: "openai",
  })
  resolvedProvider?: string;

  @ApiPropertyOptional({
    description: "解析/实际命中的上游模型名称",
    example: "gpt-4o-mini",
  })
  resolvedModel?: string;

  @ApiProperty({
    description: "本路执行状态",
    enum: ARENA_MODEL_RESULT_STATUSES,
    example: "ok",
  })
  status: ArenaModelResultStatus;

  @ApiProperty({
    description:
      "经 RuntimeSecretScrubber 脱敏后的模型回复正文（失败时为空串）",
    example:
      "在 5 亿行日志场景下，建议优先采用按时间范围的 PostgreSQL 原生分区表...",
  })
  content: string;

  @ApiPropertyOptional({
    description: "失败/超时/路由不可用时的脱敏错误说明（成功时不返回）",
    example: "模型调用超时（超过 60000ms）",
  })
  errorMessage?: string;

  @ApiProperty({
    description: "本路端到端总延迟（ms）",
    example: 1420,
  })
  latencyMs: number;

  @ApiPropertyOptional({
    description: "首 Token 延迟 TTFT（ms；流式采集成功时返回）",
    example: 310,
  })
  ttftMs?: number;

  @ApiPropertyOptional({
    description: "本路输入 Token 数（prompt_tokens）",
    example: 420,
  })
  promptTokens?: number;

  @ApiPropertyOptional({
    description: "本路输出 Token 数（completion_tokens）",
    example: 380,
  })
  completionTokens?: number;

  @ApiPropertyOptional({
    description:
      "按只读价目表估算的本路调用费用（微美元整数；查无单价时不返回）",
    example: 291,
  })
  estimatedCostMicroUsd?: number;

  @ApiPropertyOptional({
    description: "上游返回的结束原因（如 stop / length；未上报时不返回）",
    example: "stop",
  })
  finishReason?: string;
}

/** 零副作用隔离断言声明。 */
export class ArenaSideEffectsDto {
  @ApiProperty({
    description: "本次对比是否强制禁用全部外部工具（tools: []，恒为 true）",
    example: true,
  })
  toolsDisabled: boolean;

  @ApiProperty({
    description: "是否对原 Agent 会话产生任何写操作（恒为 false）",
    example: false,
  })
  sessionMutated: boolean;
}

/** 多模型并行对比汇总标杆。 */
export class ArenaCompareSummaryDto {
  @ApiPropertyOptional({
    description:
      "成功模型中端到端延迟最低的 modelRef（盲测模式下为 Model A/B/...；无成功模型时不返回）",
    example: "fast",
  })
  fastestModelRef?: string;

  @ApiPropertyOptional({
    description: "成功模型中端到端延迟最低的通道标签（A/B/C/D）",
    enum: ARENA_LANE_KEYS,
    example: "A",
  })
  fastestLaneKey?: ArenaLaneKey;

  @ApiPropertyOptional({
    description:
      "成功且有估算成本的模型中费用最低的 modelRef（盲测模式或无可用成本数据时不返回）",
    example: "fast",
  })
  cheapestModelRef?: string;

  @ApiProperty({
    description: "本次并行对比成功的模型路数",
    example: 2,
  })
  succeededCount: number;

  @ApiProperty({
    description: "本次并行对比失败或超时的模型路数",
    example: 0,
  })
  failedCount: number;

  @ApiProperty({
    description: "整次并行对比的墙钟总耗时（ms）",
    example: 2180,
  })
  totalWallMs: number;

  @ApiProperty({
    type: ArenaSideEffectsDto,
    description: "零副作用隔离声明（工具全禁用且不改写任何会话数据）",
  })
  sideEffects: ArenaSideEffectsDto;
}

/** 多模型并行对比响应体。 */
export class ArenaCompareResponseDto {
  @ApiProperty({
    type: [ArenaModelResultDto],
    description: "按去重后 modelRefs 顺序排列的逐路模型输出与度量结果",
  })
  results: ArenaModelResultDto[];

  @ApiProperty({
    type: ArenaCompareSummaryDto,
    description: "速度/成本标杆与零副作用隔离汇总",
  })
  summary: ArenaCompareSummaryDto;

  @ApiPropertyOptional({
    description: "如传入 sessionId 携带上下文，回显该会话编号",
    format: "uuid",
  })
  sessionId?: string;

  @ApiPropertyOptional({
    description: "如传入 sessionId，本次实际带入的脱敏历史上下文消息条数",
    example: 6,
  })
  contextMessageCount?: number;

  @ApiPropertyOptional({
    description:
      "持久化落盘后的竞技场运行记录编号（UUID，用于后续投票或盲测揭晓）",
    format: "uuid",
    example: "33333333-4444-4555-8666-777777777777",
  })
  arenaRunId?: string;

  @ApiPropertyOptional({
    description: "本次对比是否以盲测模式执行",
    example: true,
  })
  blindMode?: boolean;

  @ApiPropertyOptional({
    description:
      "本次对比的模型真实身份是否已揭晓（盲测模式下初始为 false，投票或主动揭晓后为 true）",
    example: false,
  })
  revealed?: boolean;
}

/** 成对投票请求体（POST /api/agent/arena/runs/:runId/vote）。 */
export class ArenaVoteRequestDto {
  @ApiProperty({
    description: "胜出通道标识（A/B/C/D）或平局/双差（tie / both_bad）",
    enum: ARENA_VOTE_OUTCOMES,
    example: "A",
  })
  @IsString()
  @IsIn(ARENA_VOTE_OUTCOMES)
  winnerLane: ArenaVoteWinnerLane;

  @ApiPropertyOptional({
    description:
      "可选企业任务场景标签（如 sql / ops_triage / sop / code / summary，最长 64 字符）",
    maxLength: 64,
    example: "sql",
  })
  @IsOptional()
  @Transform(parseOptionalTrimmedString)
  @IsString()
  @MaxLength(64)
  taskTag?: string;

  @ApiPropertyOptional({
    description: "可选人工评审备注（最长 500 字符，落盘前经脱敏处理）",
    maxLength: 500,
    example: "给出的分区裁剪 SQL 与索引建议更贴合生产 PostgreSQL 16 语法",
  })
  @IsOptional()
  @Transform(parseOptionalTrimmedString)
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** 揭晓后的单路真实模型身份、性能/成本与可选 Elo 变化。 */
export class ArenaRevealedLaneDto {
  @ApiProperty({
    description: "通道标签（A/B/C/D）",
    enum: ARENA_LANE_KEYS,
    example: "A",
  })
  laneKey: ArenaLaneKey;

  @ApiProperty({
    description: "规范化模型标识（优先 provider/model）",
    example: "openai/gpt-4o-mini",
  })
  modelRef: string;

  @ApiPropertyOptional({
    description: "调用方最初请求的模型或别名引用",
    example: "fast",
  })
  requestedModelRef?: string;

  @ApiPropertyOptional({
    description: "真实 Provider ID",
    nullable: true,
    example: "openai",
  })
  providerId: string | null;

  @ApiPropertyOptional({
    description: "真实上游模型名称",
    nullable: true,
    example: "gpt-4o-mini",
  })
  model: string | null;

  @ApiPropertyOptional({
    description:
      "若由标准档位别名解析命中，回显该别名（fast/balanced/reasoning）",
    nullable: true,
    example: "fast",
  })
  alias?: string | null;

  @ApiProperty({
    description: "本路执行状态",
    enum: ARENA_MODEL_RESULT_STATUSES,
    example: "ok",
  })
  status: ArenaModelResultStatus;

  @ApiProperty({
    description: "端到端延迟（ms）",
    example: 920,
  })
  latencyMs: number;

  @ApiPropertyOptional({
    description: "首 Token 延迟 TTFT（ms）",
    nullable: true,
    example: 240,
  })
  ttftMs?: number | null;

  @ApiPropertyOptional({
    description: "估算费用（微美元整数；查无单价时为 null）",
    nullable: true,
    example: 450,
  })
  costMicroUsd: number | null;

  @ApiPropertyOptional({
    description: "输入 Token 数",
    nullable: true,
    example: 1000,
  })
  inputTokens: number | null;

  @ApiPropertyOptional({
    description: "输出 Token 数",
    nullable: true,
    example: 500,
  })
  outputTokens: number | null;

  @ApiPropertyOptional({
    description: "投票前的 Elo 评分（投票响应返回）",
    example: 1000,
  })
  eloBefore?: number;

  @ApiPropertyOptional({
    description: "投票后的 Elo 评分（投票响应返回）",
    example: 1016,
  })
  eloAfter?: number;

  @ApiPropertyOptional({
    description: "本次投票引发的 Elo 增量（投票响应返回）",
    example: 16,
  })
  eloDelta?: number;
}

/** 单个参评模型的 Elo 增量摘要。 */
export class ArenaEloDeltaDto {
  @ApiProperty({
    description: "规范化模型标识",
    example: "openai/gpt-4o-mini",
  })
  modelRef: string;

  @ApiProperty({
    description: "投票前 Elo 分数",
    example: 1000,
  })
  eloBefore: number;

  @ApiProperty({
    description: "投票后 Elo 分数",
    example: 1016,
  })
  eloAfter: number;

  @ApiProperty({
    description: "本次投票带来的 Elo 变化量（保留 1 位小数）",
    example: 16,
  })
  delta: number;
}

/** 成对投票响应体（POST /api/agent/arena/runs/:runId/vote）。 */
export class ArenaVoteResponseDto {
  @ApiProperty({
    description: "投票记录编号（UUID）",
    format: "uuid",
  })
  voteId: string;

  @ApiProperty({
    description: "关联的竞技场运行编号（UUID）",
    format: "uuid",
  })
  arenaRunId: string;

  @ApiProperty({
    description: "胜出通道标识或 tie/both_bad",
    enum: ARENA_VOTE_OUTCOMES,
    example: "A",
  })
  winnerLane: ArenaVoteWinnerLane;

  @ApiPropertyOptional({
    description: "胜出通道对应的规范化模型标识（tie/both_bad 时为 null）",
    nullable: true,
    example: "openai/gpt-4o-mini",
  })
  winnerModelRef: string | null;

  @ApiProperty({
    description: "落败（或平局参评）模型标识列表",
    type: [String],
    example: ["anthropic/claude-3-5-sonnet"],
  })
  loserModelRefs: string[];

  @ApiPropertyOptional({
    description: "归因的企业任务场景标签",
    nullable: true,
    example: "sql",
  })
  taskTag: string | null;

  @ApiPropertyOptional({
    description: "脱敏后的评审备注",
    nullable: true,
  })
  note: string | null;

  @ApiProperty({
    description: "盲测模型身份揭晓时间（ISO 8601）",
  })
  revealedAt: string;

  @ApiProperty({
    description: "投票创建时间（ISO 8601）",
  })
  createdAt: string;

  @ApiProperty({
    type: [ArenaRevealedLaneDto],
    description: "揭晓后的各通道真实模型身份、延迟/成本指标与本票 Elo 增量",
  })
  revealedLanes: ArenaRevealedLaneDto[];

  @ApiProperty({
    type: [ArenaEloDeltaDto],
    description: "本次投票对各参评模型造成的即时 Elo 变化",
  })
  eloDeltas: ArenaEloDeltaDto[];
}

/** 不投票主动揭晓响应体（POST /api/agent/arena/runs/:runId/reveal）。 */
export class ArenaRevealResponseDto {
  @ApiProperty({
    description: "竞技场运行编号（UUID）",
    format: "uuid",
  })
  arenaRunId: string;

  @ApiProperty({
    description: "该次运行是否开启了盲测模式",
    example: true,
  })
  blindMode: boolean;

  @ApiProperty({
    description: "揭晓时间（ISO 8601；重复调用幂等返回首次揭晓时间）",
  })
  revealedAt: string;

  @ApiProperty({
    description: "当前属主是否已对该次对比完成投票",
    example: false,
  })
  voted: boolean;

  @ApiPropertyOptional({
    description: "若已投票，回显胜出通道或 tie/both_bad",
    enum: ARENA_VOTE_OUTCOMES,
  })
  winnerLane?: ArenaVoteWinnerLane;

  @ApiProperty({
    type: [ArenaRevealedLaneDto],
    description: "揭晓后的全部通道真实模型身份与性能/成本快照",
  })
  lanes: ArenaRevealedLaneDto[];
}

/** Elo 排行榜查询参数（GET /api/agent/arena/leaderboard）。 */
export class ArenaLeaderboardQueryDto {
  @ApiPropertyOptional({
    description:
      "按企业任务场景标签精确筛选（如 sql / ops_triage / sop / code / summary）",
    maxLength: 64,
    example: "sql",
  })
  @IsOptional()
  @Transform(parseOptionalTrimmedString)
  @IsString()
  @MaxLength(64)
  tag?: string;

  @ApiPropertyOptional({
    description: "统计时间窗口天数（1..365，默认 30 天）",
    minimum: 1,
    maximum: 365,
    default: 30,
    example: 30,
  })
  @IsOptional()
  @Transform(parseOptionalIntQuery)
  @IsInt()
  @Min(1)
  @Max(365)
  rangeDays?: number;
}

/** Elo 排行榜单模型统计项。 */
export class ArenaLeaderboardModelDto {
  @ApiProperty({ description: "当前排名（从 1 开始）", example: 1 })
  rank: number;

  @ApiProperty({
    description: "规范化模型标识",
    example: "anthropic/claude-3-5-sonnet",
  })
  modelRef: string;

  @ApiProperty({
    description: "确定性重放计算的 Elo 评分（基准 1000，K=32）",
    example: 1048,
  })
  elo: number;

  @ApiProperty({ description: "成对胜场数", example: 12 })
  wins: number;

  @ApiProperty({ description: "成对负场数", example: 4 })
  losses: number;

  @ApiProperty({ description: "成对平局/双差场数", example: 2 })
  ties: number;

  @ApiProperty({ description: "总成对交锋场数", example: 18 })
  matches: number;

  @ApiProperty({
    description: "胜率（wins / matches，0..1，保留 4 位小数）",
    example: 0.6667,
  })
  winRate: number;

  @ApiPropertyOptional({
    description: "统计窗口内平均端到端延迟（ms，无样本时为 null）",
    nullable: true,
    example: 1420,
  })
  avgLatencyMs: number | null;

  @ApiPropertyOptional({
    description:
      "统计窗口内平均单次估算成本（微美元整数，无价目表样本时为 null）",
    nullable: true,
    example: 6200,
  })
  avgCostMicroUsd: number | null;

  @ApiProperty({
    description: "该模型在当前窗口内最高频的企业任务标签（最多 5 个）",
    type: [String],
    example: ["sql", "ops_triage", "code"],
  })
  topTags: string[];
}

/** 紧凑两两交锋胜负矩阵单元。 */
export class ArenaHeadToHeadCellDto {
  @ApiProperty({
    description: "行模型（主视角）",
    example: "anthropic/claude-3-5-sonnet",
  })
  modelA: string;

  @ApiProperty({
    description: "列模型（对手视角）",
    example: "openai/gpt-4o-mini",
  })
  modelB: string;

  @ApiProperty({ description: "modelA 对 modelB 胜场数", example: 7 })
  wins: number;

  @ApiProperty({ description: "modelA 对 modelB 负场数", example: 2 })
  losses: number;

  @ApiProperty({ description: "双方平局/双差场数", example: 1 })
  ties: number;

  @ApiProperty({ description: "两模型总交锋场数", example: 10 })
  matches: number;

  @ApiProperty({
    description: "modelA 对 modelB 胜率（0..1，保留 4 位小数）",
    example: 0.7,
  })
  winRate: number;
}

/** 任务标签票数统计项。 */
export class ArenaTagCountDto {
  @ApiProperty({ description: "任务标签名", example: "sql" })
  tag: string;

  @ApiProperty({ description: "窗口内投票数", example: 15 })
  votes: number;
}

/** 企业多模型 Elo 排行榜与交锋矩阵响应体（GET /api/agent/arena/leaderboard）。 */
export class ArenaLeaderboardResponseDto {
  @ApiProperty({ description: "本次统计的时间窗口天数", example: 30 })
  rangeDays: number;

  @ApiPropertyOptional({
    description: "本次应用的任务标签筛选条件（未筛选时为 null）",
    nullable: true,
    example: "sql",
  })
  tag: string | null;

  @ApiProperty({ description: "Elo 基准分（恒为 1000）", example: 1000 })
  baseElo: number;

  @ApiProperty({ description: "Elo K 因子（恒为 32）", example: 32 })
  kFactor: number;

  @ApiProperty({ description: "窗口内计入统计的投票总数", example: 42 })
  totalVotes: number;

  @ApiProperty({ description: "窗口内展开的成对对决总场次", example: 54 })
  totalMatches: number;

  @ApiProperty({ description: "排行榜计算生成时间（ISO 8601）" })
  generatedAt: string;

  @ApiProperty({
    type: [ArenaLeaderboardModelDto],
    description: "按确定性 Elo 评分降序排列的模型榜单",
  })
  models: ArenaLeaderboardModelDto[];

  @ApiProperty({
    type: [ArenaHeadToHeadCellDto],
    description: "紧凑两两交锋胜负矩阵（仅包含存在实际交锋的模型对）",
  })
  headToHead: ArenaHeadToHeadCellDto[];

  @ApiProperty({
    type: [ArenaTagCountDto],
    description: "当前窗口内出现过的任务标签及票数汇总",
  })
  availableTags: ArenaTagCountDto[];
}
