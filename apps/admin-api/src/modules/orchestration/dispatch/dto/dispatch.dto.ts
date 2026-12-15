import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";

import type { OrchestrationNodeRunState } from "../../entities/orchestration-node-run.entity";

/** 触发写面的认证主体（由 controller 从 JWT 请求上下文提取）。 */
export interface NodeRuntimeActor {
  userId?: number;
  employeeId?: string;
  username?: string;
}

/** POST /orchestration-node-runs/:id/start 的入参。 */
export class StartNodeRunDto {
  @ApiProperty({
    description: "本节点绑定的工作项 ID（agent_run.work_item_id）",
    maxLength: 256,
  })
  @IsString()
  @MaxLength(256)
  workItemId: string;

  @ApiPropertyOptional({
    description:
      "执行员工；缺省依次取 node_run.assignedEmployeeId / orchestration_node.config.employeeId",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  employeeId?: string;

  @ApiPropertyOptional({ description: "执行分身 ID", maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  cloneId?: string;

  @ApiPropertyOptional({
    description: "策略版本；缺省取 orchestration_node.config.policyVersion",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  policyVersion?: string;

  @ApiPropertyOptional({ description: "授权快照（必须是父 grant 的子集）" })
  @IsOptional()
  @IsObject()
  grantSnapshot?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "覆盖节点输入快照" })
  @IsOptional()
  @IsObject()
  inputSnapshot?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "agent_run 幂等键；缺省 `${nodeRunId}:${attempt}`",
    maxLength: 256,
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  idempotencyKey?: string;

  @ApiPropertyOptional({
    description: "claim 句柄返回的 fencing token；传入时与当前有效租约核对",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  fencingToken?: number;

  @ApiPropertyOptional({
    description: "ADR-048 执行谱系 correlation_id；透传到 node.start span",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  correlationId?: string;
}

/** POST /orchestration-node-runs/:id/complete 的入参。 */
export class CompleteNodeRunDto {
  @ApiPropertyOptional({
    description: "节点结果（span 只记键名，不记值，避免敏感 payload 入表）",
  })
  @IsOptional()
  @IsObject()
  result?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "终态；缺省 succeeded",
    enum: ["succeeded", "failed"],
  })
  @IsOptional()
  @IsIn(["succeeded", "failed"])
  state?: "succeeded" | "failed";

  @ApiPropertyOptional({
    description: "失败错误码（state=failed 时写入 node.end span）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  errorCode?: string;
}

/** claim 返回的 fencing 句柄。 */
export interface NodeClaimHandle {
  nodeRunId: string;
  runId: string;
  attempt: number;
  state: OrchestrationNodeRunState;
  resourceKey: string;
  leaseId: string;
  fencingToken: number;
  traceId: string | null;
  actor: NodeRuntimeActor;
}

/** start 成功后的运行句柄（含落库事实行 ID 与 span ID）。 */
export interface NodeStartHandle extends NodeClaimHandle {
  state: "running";
  agentRunId: string;
  spanId: string;
  workItemId: string;
  employeeId: string;
  cloneId: string | null;
  inputSnapshot: Record<string, unknown>;
  correlationId: string | null;
  /**
   * 内部幂等标记（不进 Swagger DTO）：true 表示本次调用读回的是既有 running
   * 事实行（重复 start / 并发第二个 worker），没有新建 agent_run/span。
   * dispatch worker 据此把该节点归入 skipped（`idempotent_running`）且不重复
   * 调用传输层。
   */
  idempotent?: boolean;
}

/** recover 成功后的 resume 句柄（不自动重试，不新建 agent_run）。 */
export interface NodeRecoverHandle {
  nodeRunId: string;
  runId: string;
  attempt: number;
  state: "queued";
  checkpointSeq: number;
  cursor: Record<string, unknown>;
  reason: string | null;
  actor: NodeRuntimeActor;
}

/** complete 结果（重复完成 idempotent=true，不产生第二个 node.end span）。 */
export interface NodeCompleteHandle {
  nodeRunId: string;
  state: OrchestrationNodeRunState;
  agentRunId: string | null;
  result: Record<string, unknown> | null;
  idempotent: boolean;
  spanId: string | null;
}

/** HTTP 响应 DTO（Swagger 展示用，字段与 service 返回句柄逐项对应）。 */
export class NodeClaimHandleDto {
  @ApiProperty() nodeRunId: string;
  @ApiProperty() runId: string;
  @ApiProperty() attempt: number;
  @ApiProperty() state: OrchestrationNodeRunState;
  @ApiProperty() resourceKey: string;
  @ApiProperty() leaseId: string;
  @ApiProperty() fencingToken: number;
  @ApiProperty({ nullable: true }) traceId: string | null;
}

export class NodeStartHandleDto {
  @ApiProperty() nodeRunId: string;
  @ApiProperty() runId: string;
  @ApiProperty() attempt: number;
  @ApiProperty() state: "running";
  @ApiProperty() resourceKey: string;
  @ApiProperty() leaseId: string;
  @ApiProperty() fencingToken: number;
  @ApiProperty({ nullable: true }) traceId: string | null;
  @ApiProperty() agentRunId: string;
  @ApiProperty() spanId: string;
  @ApiProperty() workItemId: string;
  @ApiProperty() employeeId: string;
  @ApiProperty({ nullable: true }) cloneId: string | null;
}

export class NodeRecoverHandleDto {
  @ApiProperty() nodeRunId: string;
  @ApiProperty() runId: string;
  @ApiProperty() attempt: number;
  @ApiProperty() state: "queued";
  @ApiProperty() checkpointSeq: number;
  @ApiProperty() cursor: Record<string, unknown>;
  @ApiProperty({ nullable: true }) reason: string | null;
}

export class NodeCompleteHandleDto {
  @ApiProperty() nodeRunId: string;
  @ApiProperty() state: OrchestrationNodeRunState;
  @ApiProperty({ nullable: true }) agentRunId: string | null;
  @ApiProperty({ nullable: true }) result: Record<string, unknown> | null;
  @ApiProperty() idempotent: boolean;
  @ApiProperty({ nullable: true }) spanId: string | null;
}
