import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import {
  DOMAIN_EVENTS,
  type OrchestrationNodeRunCompletedEventPayload,
} from "../../../common/events/domain-events";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import {
  OrchestrationNodeRun,
  type OrchestrationNodeRunState,
} from "../entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../entities/orchestration-run.entity";
import { isObject, isUuid } from "../join/orchestration-shared.util";
import { OrchestrationService } from "../orchestration.service";
import { RUN_TERMINAL_STATES } from "../run-state.util";
import {
  buildDownstreamInputSnapshot,
  type UpstreamHandoffEntry,
} from "./edge-handoff-mapper.util";
import { NodeRuntimeService } from "./node-runtime.service";
import { derivePromotionVerdict } from "./orchestration-promoter-guard.util";
import {
  buildSanitizedFailureContext,
  countUsedReplans,
  edgeMatchesNodeOutcome,
  extractFailureEvalFields,
  resolveReplanPolicy,
  type FailureContextEnvelope,
  type ReplanPolicy,
} from "./orchestration-replan.util";

/**
 * MA-F2 · 多数字员工编排图出边自动推进引擎。
 *
 * 监听 `DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED`（同时暴露幂等方法
 * `advanceFromCompletedNode(runId, completedNodeRunId)` 供手动/补偿扫描调用）：
 * 1. 支持 `succeeded` 与 `failed` 终态按边条件 `triggerOn`（`'succeeded' | 'failed' | 'always'`，
 *    缺省 `'succeeded'`）评估出边；失败路由受图级 `replanPolicy.maxReplans`（0..3）有界约束，
 *    命中时向兜底/重规划目标注入脱敏 `failureContext` 信封；
 * 2. 对每个命中目标节点检查其前置入边是否全部满足进入条件（默认/`all`/`brain`
 *    要求所有入边前驱均已满足对应触发条件；`any` 任一命中即放行）；
 * 3. 经 `buildDownstreamInputSnapshot` 构造下游 `inputSnapshot`（含 `upstreamResults`、
 *    上下文边界隔离的 `handoffEnvelope` 与 `inputMapping` 映射结果），并继承 `run.rootWorkItemId`
 *    保障非根节点可派发；
 * 4. 以确定性幂等键 `edge:${runId}:${toNodeId}:${completedNodeRunId}` 调用既有
 *    `OrchestrationService.createNodeRun`，满足派发前置时自动 `claim` 入队；
 * 5. 单分支与事件顶层双层容错，绝不拖垮上游事件派发。
 */

export interface EdgeAdvanceCreatedItem {
  toNodeId: string;
  toNodeKey: string;
  nodeRunId: string;
  state: OrchestrationNodeRunState;
  idempotencyKey: string;
  matchedBranchKey: string | null;
}

export type EdgeAdvanceSkipReason =
  | "condition_not_matched"
  | "prerequisites_not_ready"
  | "already_exists"
  | "run_not_runnable"
  | "replan_budget_exhausted";

export interface EdgeAdvanceSkippedItem {
  toNodeId: string;
  toNodeKey?: string;
  reason: EdgeAdvanceSkipReason;
}

export interface EdgeAdvanceReplanExhaustedInfo {
  failedNodeKey: string;
  usedReplans: number;
  maxReplans: number;
  escalateOnExhausted: boolean;
}

export interface EdgeAdvanceOptions {
  /** 事件入口透传期望终态，防止乱序或过时事件误触发推进。 */
  expectedState?: "succeeded" | "failed";
}

export interface EdgeAdvanceResult {
  runId: string;
  completedNodeRunId: string;
  completedNodeId: string | null;
  created: EdgeAdvanceCreatedItem[];
  skipped: EdgeAdvanceSkippedItem[];
  errors: Array<{ toNodeId: string; message: string }>;
  replanExhausted?: EdgeAdvanceReplanExhaustedInfo;
}

interface SatisfiedUpstream {
  entry: UpstreamHandoffEntry;
  matchedEdge: OrchestrationEdge;
}

const EDGE_ADVANCER_ACTOR = { username: "system:edge-advancer" } as const;

function asTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function compareEdges(a: OrchestrationEdge, b: OrchestrationEdge): number {
  const keyCmp = (a.branchKey ?? "").localeCompare(b.branchKey ?? "");
  return keyCmp !== 0 ? keyCmp : String(a.id).localeCompare(String(b.id));
}

function latestRunsByNodeId(
  nodeRuns: readonly OrchestrationNodeRun[],
): Map<string, OrchestrationNodeRun> {
  const latest = new Map<string, OrchestrationNodeRun>();
  for (const row of nodeRuns) {
    const existing = latest.get(row.nodeId);
    if (!existing || Number(row.attempt) > Number(existing.attempt)) {
      latest.set(row.nodeId, row);
    }
  }
  return latest;
}

function groupEdgesByFromNode(
  edges: readonly OrchestrationEdge[],
): Map<string, OrchestrationEdge[]> {
  const grouped = new Map<string, OrchestrationEdge[]>();
  for (const edge of edges) {
    const bucket = grouped.get(edge.fromNodeId) ?? [];
    bucket.push(edge);
    grouped.set(edge.fromNodeId, bucket);
  }
  return grouped;
}

function collectMatchedTargets(
  outgoing: readonly OrchestrationEdge[],
  completedState: "succeeded" | "failed",
  result: Record<string, unknown> | null,
  nodeById: ReadonlyMap<string, OrchestrationNode>,
  failureEvalFields: Record<string, unknown> | null,
): {
  matched: Map<string, OrchestrationEdge>;
  unmatched: EdgeAdvanceSkippedItem[];
} {
  const matched = new Map<string, OrchestrationEdge>();
  const allTargets = new Set<string>();
  const sorted = [...outgoing].sort(compareEdges);
  for (const edge of sorted) {
    allTargets.add(edge.toNodeId);
    if (
      edgeMatchesNodeOutcome(
        edge.condition,
        completedState,
        result,
        failureEvalFields,
      ) &&
      !matched.has(edge.toNodeId)
    ) {
      matched.set(edge.toNodeId, edge);
    }
  }
  const unmatched: EdgeAdvanceSkippedItem[] = [];
  for (const toNodeId of allTargets) {
    if (!matched.has(toNodeId)) {
      unmatched.push({
        toNodeId,
        toNodeKey: nodeById.get(toNodeId)?.nodeKey,
        reason: "condition_not_matched",
      });
    }
  }
  return { matched, unmatched };
}

function resolveSatisfiedUpstreams(
  targetNode: OrchestrationNode,
  incomingEdges: readonly OrchestrationEdge[],
  nodeById: ReadonlyMap<string, OrchestrationNode>,
  latestByNodeId: ReadonlyMap<string, OrchestrationNodeRun>,
): SatisfiedUpstream[] | null {
  const byFromNode = groupEdgesByFromNode(incomingEdges);
  const satisfied: SatisfiedUpstream[] = [];
  let missingCount = 0;

  for (const [fromNodeId, edgesFromUpstream] of byFromNode.entries()) {
    const upstreamRun = latestByNodeId.get(fromNodeId);
    const eligible =
      upstreamRun &&
      (upstreamRun.state === "succeeded" || upstreamRun.state === "failed");
    const evalFields =
      eligible && upstreamRun.state === "failed"
        ? extractFailureEvalFields(upstreamRun.result)
        : null;
    const matchedEdge = eligible
      ? [...edgesFromUpstream]
          .sort(compareEdges)
          .find((edge) =>
            edgeMatchesNodeOutcome(
              edge.condition,
              upstreamRun.state,
              upstreamRun.result,
              evalFields,
            ),
          )
      : undefined;
    if (!upstreamRun || !matchedEdge) {
      missingCount += 1;
      continue;
    }
    const upstreamNode = nodeById.get(fromNodeId);
    satisfied.push({
      matchedEdge,
      entry: {
        nodeId: fromNodeId,
        nodeKey: upstreamNode?.nodeKey ?? fromNodeId,
        nodeRunId: upstreamRun.id,
        branchKey: matchedEdge.branchKey ?? null,
        result: isObject(upstreamRun.result) ? upstreamRun.result : null,
        inputMapping: isObject(matchedEdge.inputMapping)
          ? matchedEdge.inputMapping
          : null,
      },
    });
  }

  const ready =
    targetNode.joinPolicy === "any"
      ? satisfied.length > 0
      : missingCount === 0 && satisfied.length > 0;
  if (!ready) return null;

  satisfied.sort((a, b) =>
    (a.entry.nodeKey ?? a.entry.nodeId).localeCompare(
      b.entry.nodeKey ?? b.entry.nodeId,
    ),
  );
  return satisfied;
}

@Injectable()
export class OrchestrationEdgeAdvancerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(OrchestrationEdgeAdvancerService.name);

  private readonly onNodeRunCompleted = (payload: unknown): Promise<void> =>
    this.handleNodeRunCompleted(
      payload as OrchestrationNodeRunCompletedEventPayload,
    );

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly orchestration: OrchestrationService,
    @Optional() private readonly eventBus: DomainEventBus | null = null,
    @Optional() private readonly runtime: NodeRuntimeService | null = null,
  ) {}

  onModuleInit(): void {
    if (!this.eventBus) {
      this.logger.warn(
        "DomainEventBus unavailable; automatic ORCH_NODE_RUN_COMPLETED edge advancement is inactive",
      );
      return;
    }
    this.eventBus.on(
      DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED,
      this.onNodeRunCompleted,
    );
  }

  onModuleDestroy(): void {
    if (!this.eventBus) return;
    this.eventBus.off(
      DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED,
      this.onNodeRunCompleted,
    );
  }

  /** 事件入口：消费 `succeeded` 与 `failed`（触发 `on_failure`/`always` 边），全程 fail-open，不向总线抛错。 */
  private async handleNodeRunCompleted(
    payload: OrchestrationNodeRunCompletedEventPayload,
  ): Promise<void> {
    if (
      !payload ||
      (payload.state !== "succeeded" && payload.state !== "failed")
    ) {
      return;
    }
    const runId = asTrimmed(payload.runId);
    const nodeRunId = asTrimmed(payload.nodeRunId);
    if (!runId || !nodeRunId) return;
    try {
      await this.advanceFromCompletedNode(runId, nodeRunId, {
        expectedState: payload.state,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `edge advance listener failed (fail-open): runId=${runId} completedNodeRunId=${nodeRunId} err=${errorMessageOf(err)}`,
      );
    }
  }

  /**
   * 幂等推进入口：给定已终态（`succeeded` 或 `failed`）的节点实例，评估其出边条件、
   * 有界重规划预算与下游前置依赖，构造上下文隔离的交接 `inputSnapshot` 并建行
   * （可安全派发时一并 `claim` 入队）。
   */
  async advanceFromCompletedNode(
    runId: string,
    completedNodeRunId: string,
    options?: EdgeAdvanceOptions,
  ): Promise<EdgeAdvanceResult> {
    const summary: EdgeAdvanceResult = {
      runId,
      completedNodeRunId,
      completedNodeId: null,
      created: [],
      skipped: [],
      errors: [],
    };

    const run = await this.dataSource
      .getRepository(OrchestrationRun)
      .findOne({ where: { id: runId } });
    if (
      !run ||
      RUN_TERMINAL_STATES.includes(run.state) ||
      run.state === "paused"
    ) {
      this.logger.debug(
        `edge advance skipped (run not runnable): runId=${runId} state=${run?.state ?? "missing"}`,
      );
      return summary;
    }

    const completedNodeRun = await this.dataSource
      .getRepository(OrchestrationNodeRun)
      .findOne({ where: { id: completedNodeRunId, runId } });
    if (
      !completedNodeRun ||
      (completedNodeRun.state !== "succeeded" &&
        completedNodeRun.state !== "failed")
    ) {
      return summary;
    }
    if (
      options?.expectedState &&
      completedNodeRun.state !== options.expectedState
    ) {
      return summary;
    }
    summary.completedNodeId = completedNodeRun.nodeId;

    const [graphNodes, graphEdges, runNodeRuns] = await Promise.all([
      this.dataSource
        .getRepository(OrchestrationNode)
        .find({ where: { graphId: run.graphId } }),
      this.dataSource
        .getRepository(OrchestrationEdge)
        .find({ where: { graphId: run.graphId } }),
      this.dataSource
        .getRepository(OrchestrationNodeRun)
        .find({ where: { runId } }),
    ]);

    const nodeById = new Map(graphNodes.map((n) => [n.id, n]));
    const outgoing = graphEdges.filter(
      (edge) => edge.fromNodeId === completedNodeRun.nodeId,
    );
    if (outgoing.length === 0) return summary;

    const isFailureTrigger = completedNodeRun.state === "failed";
    const failureEvalFields = isFailureTrigger
      ? extractFailureEvalFields(completedNodeRun.result)
      : null;

    const { matched, unmatched } = collectMatchedTargets(
      outgoing,
      completedNodeRun.state,
      completedNodeRun.result,
      nodeById,
      failureEvalFields,
    );
    summary.skipped.push(...unmatched);
    if (matched.size === 0) return summary;

    const latestByNodeId = latestRunsByNodeId(runNodeRuns);
    const orderedTargets = [...matched.entries()].sort(([aId], [bId]) => {
      const aKey = nodeById.get(aId)?.nodeKey ?? aId;
      const bKey = nodeById.get(bId)?.nodeKey ?? bId;
      return aKey.localeCompare(bKey);
    });

    let failureContext: FailureContextEnvelope | null = null;
    if (isFailureTrigger) {
      const replanPolicy = await this.loadReplanPolicy(run);
      const usedReplans = countUsedReplans(runNodeRuns, run.contextSnapshot);
      const failedNodeKey =
        nodeById.get(completedNodeRun.nodeId)?.nodeKey ??
        completedNodeRun.nodeId;

      if (usedReplans >= replanPolicy.maxReplans) {
        for (const [toNodeId] of orderedTargets) {
          summary.skipped.push({
            toNodeId,
            toNodeKey: nodeById.get(toNodeId)?.nodeKey,
            reason: "replan_budget_exhausted",
          });
        }
        summary.replanExhausted = {
          failedNodeKey,
          usedReplans,
          maxReplans: replanPolicy.maxReplans,
          escalateOnExhausted: replanPolicy.escalateOnExhausted,
        };
        this.logger.warn(
          `on_failure edge advance blocked (replan budget exhausted): runId=${runId} ` +
            `failedNodeKey=${failedNodeKey} usedReplans=${usedReplans} maxReplans=${replanPolicy.maxReplans} ` +
            `escalateOnExhausted=${replanPolicy.escalateOnExhausted}`,
        );
        return summary;
      }

      const remainingReplans = Math.max(
        0,
        replanPolicy.maxReplans - usedReplans - 1,
      );
      failureContext = buildSanitizedFailureContext({
        failedNodeKey,
        failedNodeId: completedNodeRun.nodeId,
        failedNodeRunId: completedNodeRun.id,
        result: completedNodeRun.result,
        remainingReplans,
      });
    }

    for (const [toNodeId, triggerEdge] of orderedTargets) {
      await this.advanceTargetNode({
        run,
        completedNodeRunId,
        toNodeId,
        triggerEdge,
        graphEdges,
        nodeById,
        latestByNodeId,
        failureContext,
        summary,
      });
    }

    if (summary.created.length > 0 || summary.errors.length > 0) {
      this.logger.log(
        `edge advance completed: runId=${runId} fromNodeId=${completedNodeRun.nodeId} ` +
          `completedState=${completedNodeRun.state} completedNodeRunId=${completedNodeRunId} ` +
          `created=${summary.created.length} skipped=${summary.skipped.length} errors=${summary.errors.length}`,
      );
    }
    return summary;
  }

  private async loadReplanPolicy(run: OrchestrationRun): Promise<ReplanPolicy> {
    let graphSpec: unknown = null;
    try {
      const graph = await this.dataSource
        .getRepository(OrchestrationGraph)
        .findOne({ where: { id: run.graphId } });
      graphSpec = graph?.spec ?? null;
    } catch {
      graphSpec = null;
    }
    return resolveReplanPolicy({
      graphSpec,
      runContext: run.contextSnapshot,
    });
  }

  private async advanceTargetNode(ctx: {
    run: OrchestrationRun;
    completedNodeRunId: string;
    toNodeId: string;
    triggerEdge: OrchestrationEdge;
    graphEdges: readonly OrchestrationEdge[];
    nodeById: ReadonlyMap<string, OrchestrationNode>;
    latestByNodeId: ReadonlyMap<string, OrchestrationNodeRun>;
    failureContext: FailureContextEnvelope | null;
    summary: EdgeAdvanceResult;
  }): Promise<void> {
    const {
      run,
      completedNodeRunId,
      toNodeId,
      triggerEdge,
      failureContext,
      summary,
    } = ctx;
    const targetNode = ctx.nodeById.get(toNodeId);
    if (!targetNode) return;

    if (ctx.latestByNodeId.has(toNodeId)) {
      summary.skipped.push({
        toNodeId,
        toNodeKey: targetNode.nodeKey,
        reason: "already_exists",
      });
      return;
    }

    const incomingEdges = ctx.graphEdges.filter(
      (edge) => edge.toNodeId === toNodeId,
    );
    const satisfied = resolveSatisfiedUpstreams(
      targetNode,
      incomingEdges,
      ctx.nodeById,
      ctx.latestByNodeId,
    );
    if (!satisfied) {
      summary.skipped.push({
        toNodeId,
        toNodeKey: targetNode.nodeKey,
        reason: "prerequisites_not_ready",
      });
      return;
    }

    const inputSnapshot = buildDownstreamInputSnapshot({
      upstreamResults: satisfied.map((item) => item.entry),
      runContext: run.contextSnapshot,
      failureContext: failureContext
        ? (failureContext as unknown as Record<string, unknown>)
        : null,
    });
    if (!isUuid(inputSnapshot.workItemId) && isUuid(run.rootWorkItemId)) {
      inputSnapshot.workItemId = run.rootWorkItemId;
    }

    const nodeConfig = isObject(targetNode.config) ? targetNode.config : {};
    const assignedEmployeeId = isUuid(nodeConfig.employeeId)
      ? nodeConfig.employeeId
      : undefined;
    const assignedCloneId = isUuid(nodeConfig.cloneId)
      ? nodeConfig.cloneId
      : undefined;
    const idempotencyKey = `edge:${run.id}:${toNodeId}:${completedNodeRunId}`;

    try {
      const created = await this.orchestration.createNodeRun(run.id, {
        nodeKey: targetNode.nodeKey,
        attempt: 1,
        ...(assignedEmployeeId ? { assignedEmployeeId } : {}),
        ...(assignedCloneId ? { assignedCloneId } : {}),
        inputSnapshot,
        idempotencyKey,
      });

      if (created.dedupeKey && created.dedupeKey !== idempotencyKey) {
        summary.skipped.push({
          toNodeId,
          toNodeKey: targetNode.nodeKey,
          reason: "already_exists",
        });
        return;
      }

      const finalState = await this.tryPromoteCreatedNode(
        run,
        targetNode,
        created,
      );
      summary.created.push({
        toNodeId,
        toNodeKey: targetNode.nodeKey,
        nodeRunId: created.id,
        state: finalState,
        idempotencyKey,
        matchedBranchKey: triggerEdge.branchKey ?? null,
      });
    } catch (err: unknown) {
      const message = errorMessageOf(err);
      summary.errors.push({ toNodeId, message });
      this.logger.warn(
        `edge advance target failed (isolated): runId=${run.id} toNodeId=${toNodeId} ` +
          `toNodeKey=${targetNode.nodeKey} idempotencyKey=${idempotencyKey} err=${message}`,
      );
    }
  }

  /**
   * 仅当节点满足派发前置（workItemId + employeeId 同 `derivePromotionVerdict` 口径）
   * 且 `NodeRuntimeService` 可用时，fail-open 推进 `created → queued`。
   */
  private async tryPromoteCreatedNode(
    run: OrchestrationRun,
    targetNode: OrchestrationNode,
    created: {
      id: string;
      state: OrchestrationNodeRunState;
      assignedEmployeeId?: string | null;
      inputSnapshot?: Record<string, unknown>;
    },
  ): Promise<OrchestrationNodeRunState> {
    if (!this.runtime || created.state !== "created") {
      return created.state;
    }
    const verdict = derivePromotionVerdict({
      nodeRunId: created.id,
      runId: run.id,
      assignedEmployeeId: created.assignedEmployeeId ?? null,
      inputSnapshot: created.inputSnapshot ?? {},
      rootWorkItemId: run.rootWorkItemId,
      hasIncomingEdge: true,
      nodeConfig: targetNode.config ?? {},
    });
    if (!verdict.ticket) return created.state;
    try {
      const handle = await this.runtime.claim(created.id, EDGE_ADVANCER_ACTOR);
      return handle.state;
    } catch (err: unknown) {
      this.logger.warn(
        `edge advance claim skipped (kept created): runId=${run.id} nodeRunId=${created.id} err=${errorMessageOf(err)}`,
      );
      return created.state;
    }
  }
}
