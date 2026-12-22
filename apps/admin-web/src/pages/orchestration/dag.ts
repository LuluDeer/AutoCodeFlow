/**
 * P4-C DAG 布局与边标签的纯函数层（无 DOM、无 React，便于单测）。
 * 分层用 Kahn 拓扑；成环或悬空引用的节点不参与拓扑，落到末层，
 * 保证「读模型有脏边时页面仍可渲染」，不伪造执行语义。
 */
import type { GraphEdge, GraphNode, NodeRun } from './api';

export const NODE_WIDTH = 168;
export const NODE_HEIGHT = 60;
export const COLUMN_STEP = 232;
export const ROW_STEP = 104;
export const PADDING = 24;

export interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
  level: number;
}

export interface PositionedEdge {
  edge: GraphEdge;
  from: PositionedNode;
  to: PositionedNode;
}

export interface DagLayout {
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  width: number;
  height: number;
}

export function layoutDag(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): DagLayout {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const validEdges = edges.filter((edge) => byId.has(edge.fromNodeId) && byId.has(edge.toNodeId));
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of validEdges) {
    indegree.set(edge.toNodeId, (indegree.get(edge.toNodeId) ?? 0) + 1);
    outgoing.get(edge.fromNodeId)?.push(edge.toNodeId);
  }

  const levels = new Map<string, number>();
  const queue = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  for (const id of queue) levels.set(id, 0);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    const nextLevel = (levels.get(current) ?? 0) + 1;
    for (const target of outgoing.get(current) ?? []) {
      levels.set(target, Math.max(levels.get(target) ?? 0, nextLevel));
      const left = (indegree.get(target) ?? 1) - 1;
      indegree.set(target, left);
      if (left === 0) queue.push(target);
    }
  }
  const fallbackLevel = nodes.reduce((max, node) => Math.max(max, levels.get(node.id) ?? 0), 0) + 1;
  for (const node of nodes) if (!levels.has(node.id)) levels.set(node.id, fallbackLevel);

  const rowByLevel = new Map<number, number>();
  const positioned = nodes.map((node) => {
    const level = levels.get(node.id) ?? 0;
    const row = rowByLevel.get(level) ?? 0;
    rowByLevel.set(level, row + 1);
    return {
      node,
      level,
      x: PADDING + level * COLUMN_STEP,
      y: PADDING + row * ROW_STEP,
    };
  });
  const byPositionId = new Map(positioned.map((item) => [item.node.id, item]));
  const positionedEdges = validEdges
    .map((edge) => ({
      edge,
      from: byPositionId.get(edge.fromNodeId)!,
      to: byPositionId.get(edge.toNodeId)!,
    }))
    .filter((item) => item.from && item.to);

  const maxLevel = Math.max(0, ...positioned.map((item) => item.level));
  const maxRow = Math.max(0, ...rowByLevel.values());
  return {
    nodes: positioned,
    edges: positionedEdges,
    width: PADDING * 2 + maxLevel * COLUMN_STEP + NODE_WIDTH,
    height: PADDING * 2 + maxRow * ROW_STEP + NODE_HEIGHT,
  };
}

/** 条件表达式只展示键名与标量摘要：ADR-052 要求 trace/payload 不泄露敏感正文。 */
export function edgeConditionText(condition: Record<string, never> | undefined): string {
  if (!condition) return '';
  const entries = Object.entries(condition as Record<string, unknown>);
  if (entries.length === 0) return '';
  return entries
    .map(([key, value]) => `${key}=${typeof value === 'object' ? '[object]' : String(value)}`)
    .join(' ');
}

/** 同一节点多条 nodeRun（多 attempt）在 DAG 上的聚合结果。 */
export interface NodeRunAggregate {
  state: string;
  attempt: number;
  attempts: number;
  latestId: string;
}

function runTime(run: NodeRun): number {
  const raw = run.finishedAt || run.startedAt;
  const ms = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function runTieKey(run: NodeRun): string {
  return String(run.id ?? run.dedupeKey ?? '');
}

/**
 * 节点状态聚合：以 attempt 最大的 run 为主状态（attempt 缺失/非法时退回
 * startedAt/finishedAt，再退回输入顺序；平手按 id/dedupeKey 字典序，结果确定），
 * 不依赖 nodeRuns 的数组顺序。attempts 统计该节点的 run 行数。
 */
export function aggregateNodeRuns(nodeRuns: readonly NodeRun[]): Map<string, NodeRunAggregate> {
  const out = new Map<string, NodeRunAggregate>();
  const chosen = new Map<string, { run: NodeRun; index: number; time: number; attempt: number }>();
  nodeRuns.forEach((run, index) => {
    if (!run || typeof run.nodeId !== 'string' || !run.nodeId) return;
    const attempt = Number.isFinite(run.attempt) ? run.attempt : 0;
    const time = runTime(run);
    const prev = chosen.get(run.nodeId);
    const aggregate = out.get(run.nodeId);
    if (!prev || !aggregate) {
      chosen.set(run.nodeId, { run, index, time, attempt });
      out.set(run.nodeId, {
        state: String(run.state ?? ''),
        attempt,
        attempts: 1,
        latestId: String(run.id ?? ''),
      });
      return;
    }
    aggregate.attempts += 1;
    const better = attempt !== prev.attempt
      ? attempt > prev.attempt
      : time !== prev.time
        ? time > prev.time
        : runTieKey(run) !== runTieKey(prev.run)
          ? runTieKey(run) > runTieKey(prev.run)
          : index > prev.index;
    if (better) {
      chosen.set(run.nodeId, { run, index, time, attempt });
      out.set(run.nodeId, {
        state: String(run.state ?? ''),
        attempt,
        attempts: aggregate.attempts,
        latestId: String(run.id ?? ''),
      });
    }
  });
  return out;
}
