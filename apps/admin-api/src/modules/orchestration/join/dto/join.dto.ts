import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsDefined,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";

/** P4-B · fork/join 冻结入参/出参与「既有 brain 裁决端口」（ADR-051 §2）。 */

export class ForkChildDto {
  @ApiProperty({ description: "子分支的编排节点 id" })
  @IsString()
  nodeId: string;

  @ApiProperty({ description: "子分支员工 id" })
  @IsString()
  employeeId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  cloneId?: string | null;

  @ApiProperty({ description: "子工作项挂载的业务对象 id" })
  @IsString()
  businessObjectId: string;

  @ApiProperty({ description: "快照消息 id 列表（非空）", type: [String] })
  @IsArray()
  messageIds: string[];

  @ApiProperty({ description: "记忆版本（快照层，非空）" })
  @IsString()
  memoryVersion: string;

  @ApiProperty({ description: "策略版本（必须与父快照一致）" })
  @IsString()
  policyVersion: string;

  @ApiProperty({ description: "授权快照（必须为父 grant 子集）", type: Object })
  @IsObject()
  grantSnapshot: Record<string, unknown>;

  @ApiProperty({ description: "父预算分配切给本分支的 RU（>0）" })
  @IsDefined()
  budgetRu: string | number;

  @ApiPropertyOptional({ description: "子工作项/节点幂等键片段" })
  @IsOptional()
  @IsString()
  dedupeKey?: string;
}

export class ForkDto {
  @ApiProperty({ description: "父运行 id（必须与 nodeRunId 同属一条 run）" })
  @IsString()
  runId: string;

  @ApiProperty({ type: [ForkChildDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ForkChildDto)
  children: ForkChildDto[];
}

export class ReportResultDto {
  @ApiProperty({ type: Object, description: "分支结果（span 只记键名）" })
  @IsObject()
  result: Record<string, unknown>;

  @ApiProperty({ description: "同一节点结果只判定/触发下游一次" })
  @IsString()
  @MaxLength(256)
  idempotencyKey: string;
}

export type ForkChildInput = ForkChildDto;

export interface ForkedBranch {
  nodeRunId: string;
  workItemId: string;
  budgetRu: string;
  dedupeKey: string;
}

export interface ForkHandle {
  runId: string;
  parentNodeRunId: string;
  spanId: string;
  children: ForkedBranch[];
}

export interface BranchResultView {
  nodeRunId: string;
  state: string;
  result: Record<string, unknown> | null;
  budgetRu: string | null;
}

export interface OrchestrationBrainDecisionInput {
  runId: string;
  nodeRunId: string;
  policyVersion: string | null;
  branchResults: BranchResultView[];
  options: string[];
}

export interface OrchestrationBrainDecision {
  decisionId?: string | null;
  chosen?: string | null;
  rationale?: string | null;
  decidedBy?: "brain" | "human" | "manager" | null;
  policyVersion?: string | null;
  brainVersion?: string | null;
  needsHuman?: boolean;
  slaAt?: string | Date | null;
}

/**
 * brain join 只调既有裁决引擎，不复制裁决逻辑。
 * Nest 注册的 adapter 必须实现本端口；缺席时 brain 策略 fail-closed（409）。
 */
export const ORCH_BRAIN_DECISION_PORT = Symbol("ORCH_BRAIN_DECISION_PORT");

export interface OrchestrationBrainDecisionPort {
  decide(
    input: OrchestrationBrainDecisionInput,
  ): Promise<OrchestrationBrainDecision | null>;
}

export type JoinOutcome = "success" | "failed" | "pending" | "needs_human";

export interface JoinHandle {
  nodeRunId: string;
  runId: string;
  joinPolicy: "all" | "any" | "brain";
  outcome: JoinOutcome;
  chosen: string | null;
  rationale: string;
  mergeDecisionId: string;
  decisionId: string | null;
  branchResults: BranchResultView[];
  cancelledNodeRunIds: string[];
  idempotent: boolean;
  spanId: string;
}
