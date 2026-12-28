import { mindMapError } from "./mind-map.errors";

/**
 * Wave 20（w20-mind-map）：会话探索图（思维导图）的纯函数层。
 *
 * 本文件不碰数据库、不碰 Nest：给定「当前状态 + 一批 ops」返回全新状态。
 * 所有校验（未知 op / 非法 status / 重复 nodeKey / 上限 / 成环）都在这里，
 * service 只负责读、调用、事务落库。
 *
 * 状态口径（与迁移 351 的列一一对应，不含 id / 时间戳）：
 *   goal   —— 目标文本（存在保留节点 `__goal__` 的 title 上，见下）
 *   nodes  —— [{ nodeKey, title, body, kind, status, parentKey }]
 *   edges  —— [{ fromKey, toKey, rel }]
 *
 * ⚠ 目标（set_goal）的落库：只建了 nodes / edges 两张表，没有 goal 列。
 * 故约定 **保留节点键 `__goal__`**：它的 body 存目标文本（title 固定「目标」，
 * kind 固定为 "goal"）。`mindMapStateFromRows` 把它抽成顶层 `goal` 字段并从
 * nodes 列表里剔除；节点上限按「真实节点」计数，不含它。用户 ops 不能
 * 引用这个保留键（add_node 会报保留字，link / update_status 找不到）。
 */
export const MIND_MAP_STATUSES = [
  "open",
  "verified",
  "solved",
  "refuted",
] as const;
export type MindMapStatus = (typeof MIND_MAP_STATUSES)[number];

export const MIND_MAP_GOAL_NODE_KEY = "__goal__";
export const MIND_MAP_GOAL_KIND = "goal";
export const MIND_MAP_DEFAULT_STATUS: MindMapStatus = "open";
export const MIND_MAP_DEFAULT_REL = "relates";

/** 四种操作名（与 DTO 的 @IsIn 共用同一份取值）。 */
export const MIND_MAP_OP_NAMES = [
  "set_goal",
  "add_node",
  "link",
  "update_status",
] as const;
export type MindMapOpName = (typeof MIND_MAP_OP_NAMES)[number];

/** 节点 / 边 / 文本的上限（超限即拒绝，不做静默截断）。 */
export const MIND_MAP_LIMITS = {
  maxNodes: 200,
  maxEdges: 400,
  maxTitleLength: 200,
  maxBodyLength: 2000,
  maxNodeKeyLength: 64,
  maxKindLength: 32,
  maxRelLength: 32,
  maxGoalLength: 2000,
  maxOps: 100,
} as const;

/** nodeKey 只收 ASCII 标识符字符（字母、数字与 _ . : -）。 */
export const MIND_MAP_NODE_KEY_PATTERN = /^[A-Za-z0-9_.:-]+$/;

export interface MindMapNode {
  nodeKey: string;
  title: string;
  body: string | null;
  kind: string | null;
  status: MindMapStatus;
  parentKey: string | null;
}

export interface MindMapEdge {
  fromKey: string;
  toKey: string;
  rel: string;
}

export interface MindMapState {
  goal: string | null;
  nodes: MindMapNode[];
  edges: MindMapEdge[];
}

export type MindMapOp =
  | { op: "set_goal"; text: string }
  | {
      op: "add_node";
      nodeKey: string;
      title: string;
      body: string | null;
      kind: string | null;
      parentKey: string | null;
      status: MindMapStatus;
    }
  | { op: "link"; fromKey: string; toKey: string; rel: string }
  | { op: "update_status"; nodeKey: string; status: MindMapStatus };

export function isMindMapStatus(value: unknown): value is MindMapStatus {
  return (
    typeof value === "string" &&
    (MIND_MAP_STATUSES as readonly string[]).includes(value)
  );
}

export function emptyMindMapState(): MindMapState {
  return { goal: null, nodes: [], edges: [] };
}

/** 统一出错出口：非法操作走 400（MIND_MAP_INVALID_OPS），不回显堆栈。 */
function invalid(reason: string): never {
  throw mindMapError("MIND_MAP_INVALID_OPS", { reason });
}

function requireText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") invalid(`${label}必须是字符串`);
  const text = value.trim();
  if (text.length === 0) invalid(`${label}不能为空`);
  if (text.length > max) invalid(`${label}超过 ${max} 字`);
  return text;
}

function optionalText(
  value: unknown,
  label: string,
  max: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") invalid(`${label}必须是字符串`);
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > max) invalid(`${label}超过 ${max} 字`);
  return text;
}

function requireNodeKey(value: unknown, label: string): string {
  const key = requireText(value, label, MIND_MAP_LIMITS.maxNodeKeyLength);
  if (!MIND_MAP_NODE_KEY_PATTERN.test(key)) {
    invalid(`${label}只能使用字母、数字与 _ . : -`);
  }
  if (key === MIND_MAP_GOAL_NODE_KEY) invalid(`节点键 ${key} 为保留字`);
  return key;
}

function optionalNodeKey(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  return requireNodeKey(value, label);
}

function requireStatus(value: unknown, label: string): MindMapStatus {
  if (!isMindMapStatus(value)) invalid(`${label}非法：${String(value)}`);
  return value;
}

/**
 * 校验并规范化一批 ops（未知 op / 非法 status / 字段超长 → 抛 AppError）。
 * 只做「单条操作的形状」校验；重复 nodeKey、上限、成环依赖 state，在
 * `applyMindMapOps` 里判定。返回规范化后的新数组（默认值补齐、文本去空白）。
 */
export function validateOps(ops: unknown): MindMapOp[] {
  if (!Array.isArray(ops)) invalid("ops 必须是数组");
  if (ops.length === 0) invalid("ops 不能为空");
  if (ops.length > MIND_MAP_LIMITS.maxOps) {
    invalid(`单次最多 ${MIND_MAP_LIMITS.maxOps} 条操作`);
  }
  const out: MindMapOp[] = [];
  for (let index = 0; index < ops.length; index += 1) {
    const raw = ops[index];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      invalid(`第 ${index + 1} 条操作必须是对象`);
    }
    const record = raw as Record<string, unknown>;
    const op = record.op;
    if (typeof op !== "string" || op.length === 0) {
      invalid(`第 ${index + 1} 条操作缺少 op`);
    }
    switch (op) {
      case "set_goal":
        out.push({
          op: "set_goal",
          text: requireText(
            record.text,
            "目标文本",
            MIND_MAP_LIMITS.maxGoalLength,
          ),
        });
        break;
      case "add_node":
        out.push({
          op: "add_node",
          nodeKey: requireNodeKey(record.nodeKey, "节点键"),
          title: requireText(
            record.title,
            "节点标题",
            MIND_MAP_LIMITS.maxTitleLength,
          ),
          body: optionalText(
            record.body,
            "节点正文",
            MIND_MAP_LIMITS.maxBodyLength,
          ),
          kind: optionalText(
            record.kind,
            "节点类型",
            MIND_MAP_LIMITS.maxKindLength,
          ),
          parentKey: optionalNodeKey(record.parentKey, "父节点键"),
          status:
            record.status === undefined || record.status === null
              ? MIND_MAP_DEFAULT_STATUS
              : requireStatus(record.status, "节点状态"),
        });
        break;
      case "link": {
        const fromKey = requireNodeKey(record.fromKey, "起点键");
        const toKey = requireNodeKey(record.toKey, "终点键");
        if (fromKey === toKey) invalid(`连线不能自指：${fromKey}`);
        out.push({
          op: "link",
          fromKey,
          toKey,
          rel:
            record.rel === undefined || record.rel === null
              ? MIND_MAP_DEFAULT_REL
              : requireText(
                  record.rel,
                  "关系标签",
                  MIND_MAP_LIMITS.maxRelLength,
                ),
        });
        break;
      }
      case "update_status":
        out.push({
          op: "update_status",
          nodeKey: requireNodeKey(record.nodeKey, "节点键"),
          status: requireStatus(record.status, "节点状态"),
        });
        break;
      default:
        invalid(`未知操作：${op}`);
    }
  }
  return out;
}

/**
 * 有向成环检测：有环返回环上的节点键路径（首尾相同，如 ["a","b","a"]），
 * 无环返回 null。遍历顺序稳定（按边的出现顺序），便于测试与报错复现。
 * 「加 link 时检查回边」即把候选边并入现有 edges 后调它。
 */
export function detectCycle(edges: readonly MindMapEdge[]): string[] | null {
  const adjacency = new Map<string, string[]>();
  const keys: string[] = [];
  const note = (key: string): void => {
    if (!adjacency.has(key)) {
      adjacency.set(key, []);
      keys.push(key);
    }
  };
  for (const edge of edges) {
    note(edge.fromKey);
    note(edge.toKey);
    adjacency.get(edge.fromKey)!.push(edge.toKey);
  }
  const color = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (key: string): string[] | null => {
    color.set(key, 1);
    stack.push(key);
    for (const next of adjacency.get(key) ?? []) {
      const seen = color.get(next);
      if (seen === 1) {
        return [...stack.slice(stack.indexOf(next)), next];
      }
      if (seen === undefined) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(key, 2);
    return null;
  };
  for (const key of keys) {
    if (color.has(key)) continue;
    const found = visit(key);
    if (found) return found;
  }
  return null;
}

function edgeKeyOf(edge: MindMapEdge): string {
  return `${edge.fromKey}\u0000${edge.toKey}\u0000${edge.rel}`;
}

/**
 * 纯函数应用：`state` + `ops` → 新状态（**不修改入参**，返回全新对象）。
 *
 * 逐条顺序执行；遇到非法即抛（不会返回「半套状态」）：
 *  - add_node：nodeKey 已存在（含同批前面刚加的）→ 400；
 *    parentKey 必须是已存在节点；节点数上限 200；
 *  - link：两端节点必须存在；重复 (from,to,rel) 幂等跳过；成环 → 409；边上限 400；
 *  - update_status：节点必须存在；status 必须是四个值之一（任意互转，无状态机）；
 *  - set_goal：覆盖 goal 文本（≤2000 字）。
 */
export function applyMindMapOps(
  state: MindMapState,
  ops: unknown,
): MindMapState {
  const normalized = validateOps(ops);
  let goal = state.goal ?? null;
  const nodes: MindMapNode[] = state.nodes.map((node) => ({ ...node }));
  const edges: MindMapEdge[] = state.edges.map((edge) => ({ ...edge }));
  const byKey = new Map(nodes.map((node) => [node.nodeKey, node]));
  const edgeKeys = new Set(edges.map(edgeKeyOf));

  for (const op of normalized) {
    if (op.op === "set_goal") {
      goal = op.text;
      continue;
    }
    if (op.op === "add_node") {
      if (byKey.has(op.nodeKey)) invalid(`节点键已存在：${op.nodeKey}`);
      if (nodes.length >= MIND_MAP_LIMITS.maxNodes) {
        throw mindMapError("MIND_MAP_LIMIT_EXCEEDED", {
          reason: `节点数上限 ${MIND_MAP_LIMITS.maxNodes} 条`,
        });
      }
      if (op.parentKey !== null && !byKey.has(op.parentKey)) {
        invalid(`父节点不存在：${op.parentKey}`);
      }
      const node: MindMapNode = {
        nodeKey: op.nodeKey,
        title: op.title,
        body: op.body,
        kind: op.kind,
        status: op.status,
        parentKey: op.parentKey,
      };
      nodes.push(node);
      byKey.set(node.nodeKey, node);
      continue;
    }
    if (op.op === "link") {
      if (!byKey.has(op.fromKey)) invalid(`起点节点不存在：${op.fromKey}`);
      if (!byKey.has(op.toKey)) invalid(`终点节点不存在：${op.toKey}`);
      const edge: MindMapEdge = {
        fromKey: op.fromKey,
        toKey: op.toKey,
        rel: op.rel,
      };
      const key = edgeKeyOf(edge);
      if (edgeKeys.has(key)) continue;
      if (edges.length >= MIND_MAP_LIMITS.maxEdges) {
        throw mindMapError("MIND_MAP_LIMIT_EXCEEDED", {
          reason: `连线数上限 ${MIND_MAP_LIMITS.maxEdges} 条`,
        });
      }
      if (detectCycle([...edges, edge])) {
        throw mindMapError("MIND_MAP_CYCLE_DETECTED", {
          fromKey: edge.fromKey,
          toKey: edge.toKey,
        });
      }
      edges.push(edge);
      edgeKeys.add(key);
      continue;
    }
    // update_status
    const node = byKey.get(op.nodeKey);
    if (!node) invalid(`节点不存在：${op.nodeKey}`);
    node.status = op.status;
  }

  return { goal, nodes, edges };
}
