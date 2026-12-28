import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { EntityManager, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import { AgentMindMapEdge } from "./entities/agent-mind-map-edge.entity";
import { AgentMindMapNode } from "./entities/agent-mind-map-node.entity";
import {
  applyMindMapOps,
  MIND_MAP_GOAL_KIND,
  MIND_MAP_GOAL_NODE_KEY,
  validateOps,
  type MindMapEdge,
  type MindMapNode,
  type MindMapState,
  type MindMapStatus,
} from "./mind-map.util";

/** 读面：一个节点的对外形状（不含行 id 与时间戳）。 */
export interface MindMapNodeView {
  nodeKey: string;
  title: string;
  body: string | null;
  kind: string | null;
  status: MindMapStatus;
  parentKey: string | null;
}

/** 读面：一条连线的对外形状。 */
export interface MindMapEdgeView {
  fromKey: string;
  toKey: string;
  rel: string;
}

/** `getGraph` / `applyOps` 的统一返回：目标、节点、连线。 */
export interface MindMapGraph {
  goal: string | null;
  nodes: MindMapNodeView[];
  edges: MindMapEdgeView[];
}

/** 目标节点的固定 title（真正的目标文本存在 body 里，可到 2000 字）。 */
export const MIND_MAP_GOAL_TITLE = "目标";

function edgeSignature(edge: {
  fromKey: string;
  toKey: string;
  rel: string;
}): string {
  return `${edge.fromKey}\u0000${edge.toKey}\u0000${edge.rel}`;
}

/**
 * 行 → 纯状态：把保留目标节点 `__goal__` 抽成顶层 goal，节点列表里剔除它。
 * 其余字段逐列映射（列与 MindMapNode 一一对应）。
 */
export function mindMapStateFromRows(
  nodeRows: readonly AgentMindMapNode[],
  edgeRows: readonly AgentMindMapEdge[],
): MindMapState {
  const goalRow = nodeRows.find(
    (node) => node.nodeKey === MIND_MAP_GOAL_NODE_KEY,
  );
  const nodes: MindMapNode[] = nodeRows
    .filter((node) => node.nodeKey !== MIND_MAP_GOAL_NODE_KEY)
    .map((node) => ({
      nodeKey: node.nodeKey,
      title: node.title,
      body: node.body,
      kind: node.kind,
      status: node.status,
      parentKey: node.parentKey,
    }));
  const edges: MindMapEdge[] = edgeRows.map((edge) => ({
    fromKey: edge.fromKey,
    toKey: edge.toKey,
    rel: edge.rel,
  }));
  return {
    goal: goalRow ? (goalRow.body ?? goalRow.title) : null,
    nodes,
    edges,
  };
}

/** 纯状态 → 对外读面（节点按 nodeKey 排序、连线按 from/to/rel 排序，输出稳定）。 */
export function toMindMapGraph(state: MindMapState): MindMapGraph {
  const nodes = [...state.nodes]
    .sort((left, right) => left.nodeKey.localeCompare(right.nodeKey))
    .map((node) => ({
      nodeKey: node.nodeKey,
      title: node.title,
      body: node.body,
      kind: node.kind,
      status: node.status,
      parentKey: node.parentKey,
    }));
  const edges = [...state.edges]
    .sort(
      (left, right) =>
        left.fromKey.localeCompare(right.fromKey) ||
        left.toKey.localeCompare(right.toKey) ||
        left.rel.localeCompare(right.rel),
    )
    .map((edge) => ({
      fromKey: edge.fromKey,
      toKey: edge.toKey,
      rel: edge.rel,
    }));
  return { goal: state.goal, nodes, edges };
}

/**
 * Wave 20（w20-mind-map）：会话探索图服务。
 *
 * - `getGraph(sessionId, viewer)`：会话归属断言后读出 `{goal, nodes, edges}`。
 * - `applyOps(sessionId, ops, viewer)`：读全量 nodes/edges → 纯函数
 *   `applyMindMapOps` → 一个事务内 upsert 节点（按 (sessionId,nodeKey)）+
 *   删/增连线 → 返回新图。
 * - `reset(sessionId, viewer)`：清空该会话的图（可选能力，未挂 HTTP 路由）。
 *
 * 归属：`AgentSessionService.requireById`（不存在 → AGENT_SESSION_NOT_FOUND）
 * + `assertAgentSessionAccess`（ADMIN 全量；USER 仅本人；越权与不存在同形 404）。
 */
@Injectable()
export class AgentMindMapService {
  constructor(
    @InjectRepository(AgentMindMapNode)
    private readonly nodes: Repository<AgentMindMapNode>,
    @InjectRepository(AgentMindMapEdge)
    private readonly edges: Repository<AgentMindMapEdge>,
    private readonly sessions: AgentSessionService,
  ) {}

  async getGraph(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<MindMapGraph> {
    await this.assertSessionAccess(sessionId, viewer);
    return this.loadGraph(sessionId);
  }

  async applyOps(
    sessionId: string,
    ops: unknown,
    viewer?: AuthUser | null,
  ): Promise<MindMapGraph> {
    await this.assertSessionAccess(sessionId, viewer);
    // 先在事务外做纯形状校验（400 不占连接）；applyMindMapOps 里还会再验一次。
    validateOps(ops);

    await this.nodes.manager.transaction(async (em: EntityManager) => {
      const nodeRepo = em.getRepository(AgentMindMapNode);
      const edgeRepo = em.getRepository(AgentMindMapEdge);
      const nodeRows = await nodeRepo.find({ where: { sessionId } });
      const edgeRows = await edgeRepo.find({ where: { sessionId } });
      const state = mindMapStateFromRows(nodeRows, edgeRows);
      const next = applyMindMapOps(state, ops);

      await this.persistNodes(em, sessionId, next);
      await this.persistEdges(em, sessionId, edgeRows, next.edges);
    });

    return this.loadGraph(sessionId);
  }

  /** 可选：清空该会话的探索图（不经 HTTP 暴露，供 lead 或测试直接调用）。 */
  async reset(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<MindMapGraph> {
    await this.assertSessionAccess(sessionId, viewer);
    await this.nodes.manager.transaction(async (em: EntityManager) => {
      await em.getRepository(AgentMindMapEdge).delete({ sessionId });
      await em.getRepository(AgentMindMapNode).delete({ sessionId });
    });
    return { goal: null, nodes: [], edges: [] };
  }

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
  }

  private async loadGraph(sessionId: string): Promise<MindMapGraph> {
    const [nodeRows, edgeRows] = await Promise.all([
      this.nodes.find({ where: { sessionId } }),
      this.edges.find({ where: { sessionId } }),
    ]);
    return toMindMapGraph(mindMapStateFromRows(nodeRows, edgeRows));
  }

  /**
   * 事务内 upsert 节点（冲突键 = 业务唯一键 (sessionId,nodeKey)），并把
   * goal 写成保留节点 `__goal__` 的 body。目标文本只增不删（ops 无 clear）。
   */
  private async persistNodes(
    em: EntityManager,
    sessionId: string,
    next: MindMapState,
  ): Promise<void> {
    const rows: Array<Partial<AgentMindMapNode>> = next.nodes.map((node) => ({
      sessionId,
      nodeKey: node.nodeKey,
      title: node.title,
      body: node.body,
      kind: node.kind,
      status: node.status,
      parentKey: node.parentKey,
      updatedAt: new Date(),
    }));
    if (next.goal !== null) {
      rows.push({
        sessionId,
        nodeKey: MIND_MAP_GOAL_NODE_KEY,
        title: MIND_MAP_GOAL_TITLE,
        body: next.goal,
        kind: MIND_MAP_GOAL_KIND,
        status: "open",
        parentKey: null,
        updatedAt: new Date(),
      });
    }
    if (rows.length === 0) return;
    await em
      .getRepository(AgentMindMapNode)
      .upsert(rows as Array<Partial<AgentMindMapNode>>, [
        "sessionId",
        "nodeKey",
      ]);
  }

  /** 事务内做连线差量：只插新增、只删消失（重复连线不重复落库）。 */
  private async persistEdges(
    em: EntityManager,
    sessionId: string,
    currentEdges: readonly AgentMindMapEdge[],
    nextEdges: readonly MindMapEdge[],
  ): Promise<void> {
    const edgeRepo = em.getRepository(AgentMindMapEdge);
    const currentKeys = new Set(currentEdges.map(edgeSignature));
    const nextKeys = new Set(nextEdges.map(edgeSignature));
    for (const edge of nextEdges) {
      if (currentKeys.has(edgeSignature(edge))) continue;
      await edgeRepo.insert({
        sessionId,
        fromKey: edge.fromKey,
        toKey: edge.toKey,
        rel: edge.rel,
      });
    }
    for (const edge of currentEdges) {
      if (nextKeys.has(edgeSignature(edge))) continue;
      await edgeRepo.delete({
        sessionId,
        fromKey: edge.fromKey,
        toKey: edge.toKey,
        rel: edge.rel,
      });
    }
  }
}
