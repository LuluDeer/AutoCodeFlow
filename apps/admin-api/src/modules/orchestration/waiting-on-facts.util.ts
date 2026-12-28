/**
 * P1-4 · 等待读面的**只读取数**（TypeORM 仓储，零写入、零状态推断之外的副作用）。
 *
 * 与 `waiting-on.util.ts`（纯派生）分文件：本文件只负责把一次 run 详情所需的
 * 等待事实按 `nodeRunId` 聚合起来。controller 以 `@Optional()` 注入三张已在
 * `orchestration.module.ts` forFeature 注册的实体仓储（AgentCheckpoint /
 * OrchestrationIntervention / MergeDecision），**不需要改 module**：
 *   · 每个节点「当前 attempt 的最新一条检查点」（任意 kind —— 不能只取
 *     await_approval，否则放行后的旧检查点会被误报成还在审批）；
 *   · 每个节点最近一条人工干预记录（给 blocked 等 resume 提供起点）；
 *   · 每个节点的 merge_decision（proposed ⇒ 还在等分支从节点）。
 *
 * 任意仓储缺席（单测直接 new / 裁剪装配）⇒ 对应事实为空，不抛错；controller 的
 * 降级路径仍能用 node_run 自身列判出 escalated / blocked / 逾期 SLA。
 *
 * 注意：`task_executions` 的谱系在 jsonb `params._orchestration` 且**没有表达式
 * 索引**，按 run 反查会逼出大表扫描；因此 run 详情读面**不查**执行行，
 * `taskState` 留给已有该事实的调用方（如脚本节点对账）传入。
 */

import { In, type Repository } from "typeorm";

import type { AgentCheckpoint } from "./entities/agent-checkpoint.entity";
import type { MergeDecision } from "./entities/merge-decision.entity";
import type { OrchestrationIntervention } from "./entities/orchestration-intervention.entity";
import type {
  WaitingCheckpointFact,
  WaitingInterventionFact,
  WaitingMergeFact,
} from "./waiting-on.util";

/** 读 scoped 等待事实所需的节点身份（node_run 主键 + 当前 attempt）。 */
export interface WaitingNodeIdentity {
  nodeRunId: string;
  attempt: number;
}

/** 只读仓储面：只要 `find`（内存假实现也能满足）。三者都可缺席。 */
export interface WaitingFactsRepositories {
  checkpoints?: Pick<Repository<AgentCheckpoint>, "find"> | null;
  interventions?: Pick<Repository<OrchestrationIntervention>, "find"> | null;
  merges?: Pick<Repository<MergeDecision>, "find"> | null;
}

export interface NodeWaitingFacts {
  /** 当前 attempt 最新一条检查点；没有 ⇒ null。 */
  checkpoint: WaitingCheckpointFact | null;
  /** 最近一条节点级人工干预；没有 ⇒ null。 */
  intervention: WaitingInterventionFact | null;
  /** 节点的 merge_decision 行（任意状态）；没有 ⇒ null。 */
  merge: WaitingMergeFact | null;
}

function ensureFacts(
  map: Map<string, NodeWaitingFacts>,
  nodeRunId: string,
): NodeWaitingFacts {
  let existing = map.get(nodeRunId);
  if (!existing) {
    existing = { checkpoint: null, intervention: null, merge: null };
    map.set(nodeRunId, existing);
  }
  return existing;
}

/**
 * 取齐三类只读事实并按 nodeRunId 归并。任一仓储缺席 ⇒ 该类事实为空；
 * 查询失败会 reject（由调用方决定降级策略）——不吞错、不把「查不到」伪装成
 * 「没有在等」。空节点列表直接返回空 Map（不产生查询）。
 */
export async function loadRunWaitingFacts(
  repos: WaitingFactsRepositories,
  runId: string,
  nodes: readonly WaitingNodeIdentity[],
): Promise<Map<string, NodeWaitingFacts>> {
  const facts = new Map<string, NodeWaitingFacts>();
  if (nodes.length === 0) return facts;

  const ids = [...new Set(nodes.map((node) => node.nodeRunId))];
  const attempts = [...new Set(nodes.map((node) => node.attempt))];
  const currentAttempt = new Map(
    nodes.map((node) => [node.nodeRunId, node.attempt]),
  );

  const [checkpointRows, interventionRows, mergeRows] = await Promise.all([
    repos.checkpoints
      ? repos.checkpoints.find({
          where: { nodeRunId: In(ids), attempt: In(attempts) },
          select: {
            nodeRunId: true,
            attempt: true,
            kind: true,
            seq: true,
            cursor: true,
            createdAt: true,
          },
          order: { seq: "DESC" },
        })
      : [],
    repos.interventions
      ? repos.interventions.find({
          where: { runId },
          select: {
            nodeRunId: true,
            action: true,
            afterState: true,
            createdAt: true,
          },
          order: { createdAt: "DESC", id: "DESC" },
        })
      : [],
    repos.merges
      ? repos.merges.find({
          where: { runId },
          select: { nodeRunId: true, status: true, createdAt: true },
          order: { createdAt: "DESC", id: "DESC" },
        })
      : [],
  ]);

  // 检查点：`seq` 全局 DESC ⇒ 每个节点首次命中的那条就是当前 attempt 的最新。
  // 查询的 attempt IN (...) 是跨节点并集，还要按各自当前 attempt 精确过滤。
  for (const row of checkpointRows) {
    if (currentAttempt.get(row.nodeRunId) !== row.attempt) continue;
    if (facts.get(row.nodeRunId)?.checkpoint) continue;
    ensureFacts(facts, row.nodeRunId).checkpoint = {
      kind: row.kind,
      seq: row.seq,
      cursor: row.cursor ?? null,
      createdAt: row.createdAt ?? null,
    };
  }

  // 干预：created_at DESC, id DESC ⇒ 每个节点首次命中即最近一条。
  for (const row of interventionRows) {
    if (!row.nodeRunId) continue;
    if (facts.get(row.nodeRunId)?.intervention) continue;
    ensureFacts(facts, row.nodeRunId).intervention = {
      action: row.action,
      afterState: row.afterState,
      createdAt: row.createdAt ?? null,
    };
  }

  // merge_decision：同样按 created_at DESC, id DESC 取每个节点第一条。
  for (const row of mergeRows) {
    if (facts.get(row.nodeRunId)?.merge) continue;
    ensureFacts(facts, row.nodeRunId).merge = {
      status: row.status,
      createdAt: row.createdAt ?? null,
    };
  }

  return facts;
}
