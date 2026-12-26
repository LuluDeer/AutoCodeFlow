import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  SUBAGENT_ANNOUNCE_MODES,
  type SubagentAnnounceMode,
} from "../agent-subagent-announce.service";
import type { SubagentAnnounceState } from "../subagent-tree";

/**
 * W3-3：派生子代理（spawn）请求体。
 *
 * 父会话由路由/工具上下文给出，不在 body 里接受——避免调用方伪造父会话归属。
 */
export class SpawnSubagentDto {
  @ApiProperty({ description: "交给子代理执行的任务指令（1..4000 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  task!: string;

  @ApiPropertyOptional({ description: "子会话标题/标签（可选，1..128 字）" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  label?: string;

  @ApiPropertyOptional({
    description:
      "子代理终态回报模式：each（默认，逐个立即唤醒父会话）或 barrier（同批次全员终态后合流回报）",
    enum: SUBAGENT_ANNOUNCE_MODES,
  })
  @IsOptional()
  @IsIn(SUBAGENT_ANNOUNCE_MODES)
  announceMode?: SubagentAnnounceMode;

  @ApiPropertyOptional({
    description: "同批次并行子代理分组 UUID（announceMode 为 barrier 时必填）",
    format: "uuid",
  })
  @IsOptional()
  @IsUUID()
  batchId?: string;
}

/** 向在管子代理追加一条指令。 */
export class SubagentMessageDto {
  @ApiProperty({ description: "发给子代理的消息正文（1..4000 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message!: string;
}

/** Wave 18：等待子代理（wait / wait_all）请求体。 */
export class SubagentWaitDto {
  @ApiPropertyOptional({
    description: "最长等待毫秒数（默认 30000，最大 120000）",
    minimum: 1000,
    maximum: 120000,
  })
  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(120000)
  timeoutMs?: number;
}

/** Wave 18：GET agent/subagent-policy 响应。 */
export class SubagentPolicyDto {
  @ApiProperty({ description: "同一父会话的非终态子代理并发上限" })
  maxConcurrent: number;

  @ApiProperty({ description: "子代理默认超时（毫秒）" })
  timeoutMs: number;
}

/** W45-5：子代理拓扑树节点。 */
export class SubagentTreeNodeDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ nullable: true, format: "uuid" })
  parentSessionId: string | null;

  @ApiProperty({ description: "树深度（根=0）" })
  depth: number;

  @ApiProperty()
  status: string;

  @ApiProperty()
  kind: string;

  @ApiProperty({ nullable: true })
  title: string | null;

  @ApiProperty({ nullable: true })
  summary: string | null;

  @ApiProperty({ nullable: true })
  errorMessage: string | null;

  @ApiProperty()
  totalSteps: number;

  @ApiProperty()
  totalToolCalls: number;

  @ApiProperty()
  totalTokensIn: number;

  @ApiProperty()
  totalTokensOut: number;

  @ApiProperty({ nullable: true })
  waitingFor: string | null;

  @ApiProperty({ nullable: true, enum: SUBAGENT_ANNOUNCE_MODES })
  announceMode: SubagentAnnounceMode | null;

  @ApiProperty({ nullable: true, format: "uuid" })
  batchId: string | null;

  @ApiProperty({ nullable: true, format: "date-time" })
  announcedAt: string | null;

  @ApiProperty({
    enum: ["none", "pending", "waiting_barrier", "announced", "unannounced"],
  })
  announceState: SubagentAnnounceState;

  @ApiProperty({ nullable: true, description: "执行耗时（毫秒）" })
  durationMs: number | null;

  @ApiProperty({ nullable: true, format: "date-time" })
  startedAt: string | null;

  @ApiProperty({ nullable: true, format: "date-time" })
  finishedAt: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ nullable: true, format: "date-time" })
  subagentTimeoutAt: string | null;

  @ApiProperty({ type: () => [SubagentTreeNodeDto] })
  children: SubagentTreeNodeDto[];
}

/** W45-5：子代理拓扑树聚合统计。 */
export class SubagentTreeSummaryDto {
  @ApiProperty()
  totalNodes: number;

  @ApiProperty()
  maxDepth: number;

  @ApiProperty()
  running: number;

  @ApiProperty()
  pending: number;

  @ApiProperty()
  waitingInput: number;

  @ApiProperty()
  succeeded: number;

  @ApiProperty()
  failed: number;

  @ApiProperty()
  aborted: number;

  @ApiProperty()
  budgetExceeded: number;

  @ApiProperty()
  announced: number;

  @ApiProperty()
  waitingBarrier: number;
}

/** W45-5：GET agent/sessions/:id/subagents/tree 响应。 */
export class SubagentTreeResponseDto {
  @ApiProperty({ format: "uuid" })
  rootSessionId: string;

  @ApiProperty({ type: () => SubagentTreeNodeDto })
  root: SubagentTreeNodeDto;

  @ApiProperty({ type: () => SubagentTreeSummaryDto })
  summary: SubagentTreeSummaryDto;

  @ApiProperty({ description: "是否因超过节点上限而截断" })
  truncated: boolean;
}
