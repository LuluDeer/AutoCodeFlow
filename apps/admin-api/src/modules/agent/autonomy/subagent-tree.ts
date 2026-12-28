import type { DataSource } from "typeorm";

import { AGENT_TERMINAL_STATUSES } from "../entities/agent-session.entity";
import {
  computeSessionDurationMs,
  type SubagentAnnounceMode,
} from "./agent-subagent-announce.service";

/** 子代理拓扑树最大展开深度（防异常脏数据成环/过深）。 */
export const SUBAGENT_TREE_MAX_DEPTH = 8;

/** 子代理拓扑树单次最大返回节点数（防超大树拖垮读面）。 */
export const SUBAGENT_TREE_MAX_NODES = 500;

const TERMINAL_SET = new Set<string>(AGENT_TERMINAL_STATUSES);

/** 节点回报状态（供前端拓扑与 CLI `acf agent tree` 渲染）。 */
export type SubagentAnnounceState =
  "none" | "pending" | "waiting_barrier" | "announced" | "unannounced";

export interface SubagentTreeRow {
  id: string;
  parentSessionId: string | null;
  status: string;
  kind: string;
  title: string | null;
  summary: string | null;
  errorMessage: string | null;
  totalSteps: number;
  totalToolCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
  waitingFor: string | null;
  subagentTimeoutAt: Date | string | null;
  subagentAnnouncedAt: Date | string | null;
  subagentBatchId: string | null;
  subagentAnnounceMode: string | null;
  startedAt: Date | string | null;
  finishedAt: Date | string | null;
  createdAt: Date | string;
  depth: number;
}

export interface SubagentTreeNode {
  sessionId: string;
  parentSessionId: string | null;
  depth: number;
  status: string;
  kind: string;
  title: string | null;
  summary: string | null;
  errorMessage: string | null;
  totalSteps: number;
  totalToolCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
  waitingFor: string | null;
  announceMode: SubagentAnnounceMode | null;
  batchId: string | null;
  announcedAt: string | null;
  announceState: SubagentAnnounceState;
  durationMs: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  subagentTimeoutAt: string | null;
  children: SubagentTreeNode[];
}

export interface SubagentTreeSummary {
  totalNodes: number;
  maxDepth: number;
  running: number;
  pending: number;
  waitingInput: number;
  succeeded: number;
  failed: number;
  aborted: number;
  budgetExceeded: number;
  announced: number;
  waitingBarrier: number;
}

export interface SubagentTreeResult {
  rootSessionId: string;
  root: SubagentTreeNode;
  summary: SubagentTreeSummary;
  truncated: boolean;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function normalizeAnnounceMode(
  raw: string | null | undefined,
): SubagentAnnounceMode | null {
  if (raw === "each" || raw === "barrier") return raw;
  return null;
}

export function resolveAnnounceState(input: {
  isRoot: boolean;
  status: string;
  announceMode: SubagentAnnounceMode | null;
  batchId: string | null;
  announcedAt: string | null;
}): SubagentAnnounceState {
  if (input.isRoot) return "none";
  if (input.announcedAt !== null) return "announced";
  if (!TERMINAL_SET.has(input.status)) return "pending";
  if (input.announceMode === "barrier" && input.batchId !== null) {
    return "waiting_barrier";
  }
  return "unannounced";
}

/**
 * 一次递归 CTE 拉取整棵父子拓扑及 W45-5 新增回报列，防环且有界。
 */
export async function querySubagentTreeRows(
  dataSource: DataSource,
  rootSessionId: string,
): Promise<{ rows: SubagentTreeRow[]; truncated: boolean }> {
  const limit = SUBAGENT_TREE_MAX_NODES + 1;
  const rows = (await dataSource.query(
    `WITH RECURSIVE tree AS (
       SELECT s."id",
              s."parentSessionId",
              s."status",
              s."kind",
              s."title",
              s."summary",
              s."errorMessage",
              s."totalSteps",
              s."totalToolCalls",
              s."totalTokensIn",
              s."totalTokensOut",
              s."waitingFor",
              s."subagentTimeoutAt",
              s."subagentAnnouncedAt",
              s."subagentBatchId",
              s."subagentAnnounceMode",
              s."startedAt",
              s."finishedAt",
              s."createdAt",
              0 AS "depth",
              ARRAY[s."id"] AS "path"
         FROM "agent_sessions" s
        WHERE s."id" = $1
       UNION ALL
       SELECT c."id",
              c."parentSessionId",
              c."status",
              c."kind",
              c."title",
              c."summary",
              c."errorMessage",
              c."totalSteps",
              c."totalToolCalls",
              c."totalTokensIn",
              c."totalTokensOut",
              c."waitingFor",
              c."subagentTimeoutAt",
              c."subagentAnnouncedAt",
              c."subagentBatchId",
              c."subagentAnnounceMode",
              c."startedAt",
              c."finishedAt",
              c."createdAt",
              t."depth" + 1 AS "depth",
              t."path" || c."id" AS "path"
         FROM "agent_sessions" c
         JOIN tree t ON c."parentSessionId" = t."id"
        WHERE t."depth" < $2
          AND NOT (c."id" = ANY(t."path"))
     )
     SELECT "id",
            "parentSessionId",
            "status",
            "kind",
            "title",
            "summary",
            "errorMessage",
            "totalSteps",
            "totalToolCalls",
            "totalTokensIn",
            "totalTokensOut",
            "waitingFor",
            "subagentTimeoutAt",
            "subagentAnnouncedAt",
            "subagentBatchId",
            "subagentAnnounceMode",
            "startedAt",
            "finishedAt",
            "createdAt",
            "depth"
       FROM tree
      ORDER BY "depth" ASC, "createdAt" ASC, "id" ASC
      LIMIT $3`,
    [rootSessionId, SUBAGENT_TREE_MAX_DEPTH, limit],
  )) as SubagentTreeRow[];

  const list = Array.isArray(rows) ? rows : [];
  const truncated = list.length > SUBAGENT_TREE_MAX_NODES;
  return {
    rows: truncated ? list.slice(0, SUBAGENT_TREE_MAX_NODES) : list,
    truncated,
  };
}

/**
 * 将扁平节点列表组装成父子拓扑树，并汇总状态 / 回报态 / 深度指标。
 */
export function buildSubagentTree(
  rootSessionId: string,
  rows: SubagentTreeRow[],
  options: { nowMs?: number; truncated?: boolean } = {},
): SubagentTreeResult {
  const nowMs = options.nowMs ?? Date.now();
  const byId = new Map<string, SubagentTreeNode>();
  const summary: SubagentTreeSummary = {
    totalNodes: 0,
    maxDepth: 0,
    running: 0,
    pending: 0,
    waitingInput: 0,
    succeeded: 0,
    failed: 0,
    aborted: 0,
    budgetExceeded: 0,
    announced: 0,
    waitingBarrier: 0,
  };

  for (const row of rows) {
    const isRoot = row.id === rootSessionId;
    const announcedAt = toIsoOrNull(row.subagentAnnouncedAt);
    const announceMode = normalizeAnnounceMode(row.subagentAnnounceMode);
    const batchId = row.subagentBatchId ?? null;
    const announceState = resolveAnnounceState({
      isRoot,
      status: row.status,
      announceMode,
      batchId,
      announcedAt,
    });
    const isTerminal = TERMINAL_SET.has(row.status);
    const durationMs = isTerminal
      ? row.finishedAt
        ? computeSessionDurationMs(row.startedAt, row.finishedAt, row.createdAt)
        : null
      : computeSessionDurationMs(row.startedAt, null, row.createdAt, nowMs);

    const depth = Number(row.depth ?? 0);
    const node: SubagentTreeNode = {
      sessionId: row.id,
      parentSessionId: row.parentSessionId ?? null,
      depth,
      status: row.status,
      kind: row.kind,
      title: row.title ?? null,
      summary: row.summary ?? null,
      errorMessage: row.errorMessage ?? null,
      totalSteps: Number(row.totalSteps ?? 0),
      totalToolCalls: Number(row.totalToolCalls ?? 0),
      totalTokensIn: Number(row.totalTokensIn ?? 0),
      totalTokensOut: Number(row.totalTokensOut ?? 0),
      waitingFor: row.waitingFor ?? null,
      announceMode,
      batchId,
      announcedAt,
      announceState,
      durationMs,
      startedAt: toIsoOrNull(row.startedAt),
      finishedAt: toIsoOrNull(row.finishedAt),
      createdAt: toIsoOrNull(row.createdAt) ?? new Date(nowMs).toISOString(),
      subagentTimeoutAt: toIsoOrNull(row.subagentTimeoutAt),
      children: [],
    };

    byId.set(node.sessionId, node);
    summary.totalNodes += 1;
    if (depth > summary.maxDepth) summary.maxDepth = depth;
    switch (node.status) {
      case "running":
        summary.running += 1;
        break;
      case "pending":
        summary.pending += 1;
        break;
      case "waiting_input":
        summary.waitingInput += 1;
        break;
      case "succeeded":
        summary.succeeded += 1;
        break;
      case "failed":
        summary.failed += 1;
        break;
      case "aborted":
        summary.aborted += 1;
        break;
      case "budget_exceeded":
        summary.budgetExceeded += 1;
        break;
      default:
        break;
    }
    if (announceState === "announced") summary.announced += 1;
    if (announceState === "waiting_barrier") summary.waitingBarrier += 1;
  }

  for (const node of byId.values()) {
    if (node.sessionId === rootSessionId) continue;
    if (node.parentSessionId) {
      const parent = byId.get(node.parentSessionId);
      if (parent) {
        parent.children.push(node);
      }
    }
  }

  const root = byId.get(rootSessionId);
  if (!root) {
    throw new Error(`subagent tree missing root session: ${rootSessionId}`);
  }

  return {
    rootSessionId,
    root,
    summary,
    truncated: Boolean(options.truncated),
  };
}
