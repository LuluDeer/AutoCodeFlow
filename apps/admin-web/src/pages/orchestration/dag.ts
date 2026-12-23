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

/**
 * 同一节点多条 nodeRun（多 attempt）在 DAG 上的聚合结果。
 *
 * `state` 是**按 nodeId 折叠后的展示状态**，不是「最大 attempt 的原始状态」：
 *   · 空集 → 没有条目（未观察 ≠ pending，不凭空造状态）；
 *   · 任一 running → running（「还在动吗」优先于失败）；blocked / escalated 同属
 *     未结算的在途态，按 escalated → blocked 的固定顺序压过失败；
 *   · 未结算（created/queued）与已结算混在一起 → running（开始了、没结束）；
 *   · 全部 created / queued → pending（本视图独有的聚合值，不是后端状态）；
 *   · 全部结算：任一 failed → failed；否则 succeeded → cancelled → taken_over。
 *
 * 折叠只看状态的多重集，与 nodeRuns 数组顺序无关；重复行按 id（缺省 dedupeKey）
 * 去重，不虚增 attempts。只产出按 nodeId 的叠加表，不增删图的节点与边。
 */
export type NodeRunAggregateState = NodeRun['state'] | 'pending';

export interface NodeRunAggregate {
  state: NodeRunAggregateState;
  /** 已去重输入里数值最大的 attempt（无有效 attempt 时为 0）。 */
  attempt: number;
  /** 该节点去重后的 run 条数。 */
  attempts: number;
  latestId: string;
}

const PENDING_RUN_STATES = new Set(['created', 'queued']);
const SETTLED_RUN_STATES = new Set(['succeeded', 'failed', 'cancelled', 'taken_over']);

/**
 * 状态多重集 → 一个展示状态（纯函数，顺序无关）。规则见 NodeRunAggregate 注释。
 * 未知状态不抛：有已知状态时按已知规则折叠；只剩未知状态时取字典序最小者，
 * 保证同一输入集合的任何排列结果一致。
 */
export function aggregateNodeRunState(
  states: readonly string[],
): NodeRunAggregateState | undefined {
  if (states.length === 0) return undefined;
  const distinct = [...new Set(states)];
  if (distinct.includes('running')) return 'running';
  if (distinct.includes('escalated')) return 'escalated';
  if (distinct.includes('blocked')) return 'blocked';
  const pending = distinct.some((state) => PENDING_RUN_STATES.has(state));
  const settled = distinct.some((state) => SETTLED_RUN_STATES.has(state));
  if (pending) return settled ? 'running' : 'pending';
  if (distinct.includes('failed')) return 'failed';
  if (distinct.includes('succeeded')) return 'succeeded';
  if (distinct.includes('cancelled')) return 'cancelled';
  if (distinct.includes('taken_over')) return 'taken_over';
  return [...distinct].sort()[0];
}

function runTime(run: NodeRun): number {
  const raw = run.finishedAt || run.startedAt;
  const ms = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function runTieKey(run: NodeRun): string {
  return String(run.id ?? run.dedupeKey ?? '');
}

function runAttempt(run: NodeRun): number {
  return Number.isFinite(run.attempt) ? run.attempt : 0;
}

/** 重复行的身份：优先 id，缺省 dedupeKey；两者都没有时无法判重，按独立行计。 */
function runIdentity(run: NodeRun): string {
  const id = String(run.id ?? '').trim();
  if (id) return `id:${id}`;
  const dedupeKey = String(run.dedupeKey ?? '').trim();
  return dedupeKey ? `key:${dedupeKey}` : '';
}

interface LatestCandidate {
  run: NodeRun;
  index: number;
  time: number;
  attempt: number;
}

/** 最大 attempt 的确定性择优：attempt → 时间 → id/dedupeKey → state → 输入序号。 */
function isLaterCandidate(left: LatestCandidate, right: LatestCandidate): boolean {
  if (left.attempt !== right.attempt) return left.attempt > right.attempt;
  if (left.time !== right.time) return left.time > right.time;
  const leftKey = runTieKey(left.run);
  const rightKey = runTieKey(right.run);
  if (leftKey !== rightKey) return leftKey > rightKey;
  const leftState = String(left.run.state ?? '');
  const rightState = String(right.run.state ?? '');
  if (leftState !== rightState) return leftState > rightState;
  return left.index > right.index;
}

/**
 * 按 nodeId 聚合（纯函数）：状态折叠见 aggregateNodeRunState；attempt / latestId
 * 仍取最大 attempt（缺失时退回时间、id 字典序），供 DAG 的 #N / ×N 标注使用。
 * 重复行（同 id，缺省同 dedupeKey）只计一次。
 */
export function aggregateNodeRuns(nodeRuns: readonly NodeRun[]): Map<string, NodeRunAggregate> {
  const groups = new Map<string, NodeRun[]>();
  const seen = new Set<string>();
  for (const run of nodeRuns) {
    if (!run || typeof run.nodeId !== 'string' || !run.nodeId) continue;
    const identity = runIdentity(run);
    if (identity) {
      const dedupe = `${run.nodeId}\u0000${identity}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
    }
    const group = groups.get(run.nodeId);
    if (group) group.push(run);
    else groups.set(run.nodeId, [run]);
  }

  const out = new Map<string, NodeRunAggregate>();
  for (const [nodeId, runs] of groups) {
    const state = aggregateNodeRunState(runs.map((run) => String(run.state ?? '')));
    if (state === undefined) continue;
    let latest: LatestCandidate = {
      run: runs[0],
      index: 0,
      time: runTime(runs[0]),
      attempt: runAttempt(runs[0]),
    };
    for (let index = 1; index < runs.length; index += 1) {
      const candidate: LatestCandidate = {
        run: runs[index],
        index,
        time: runTime(runs[index]),
        attempt: runAttempt(runs[index]),
      };
      if (isLaterCandidate(candidate, latest)) latest = candidate;
    }
    out.set(nodeId, {
      state,
      attempt: latest.attempt,
      attempts: runs.length,
      latestId: String(latest.run.id ?? ''),
    });
  }
  return out;
}
