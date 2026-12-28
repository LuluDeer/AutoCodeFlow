import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, EntityManager, In } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNodeRun } from "../entities/orchestration-node-run.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import {
  buildGraphExportDocument,
  validateOrchestrationGraphDraft,
} from "../graph-tools/orchestration-graph-validator.util";
import {
  MAX_REVISION_CHANGE_NOTE_LENGTH,
  type CreateOrchestrationRevisionSnapshotDto,
  type OrchestrationGraphRevisionDiffDto,
  type OrchestrationGraphRevisionItemDto,
  type OrchestrationGraphRevisionListDto,
  type RollbackOrchestrationRevisionDto,
  type RollbackOrchestrationRevisionResultDto,
} from "./dto/orchestration-revisions.dto";
import { OrchestrationGraphRevision } from "./entities/orchestration-graph-revision.entity";
import {
  deepEqualJson,
  diffGraphSnapshots,
  parseGraphRevisionSnapshot,
} from "./orchestration-graph-diff.util";

/** 图级事务 advisory lock（与 `OrchestrationService.addEdge` 复用同一锁域，串行化结构变更与快照/回滚）。 */
const GRAPH_LOCK_PREFIX = "orchgraph:";
const GRAPH_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1))";

function normalizeChangeNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_REVISION_CHANGE_NOTE_LENGTH) {
    return trimmed.slice(0, MAX_REVISION_CHANGE_NOTE_LENGTH);
  }
  return trimmed;
}

function toIsoString(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function assertPositiveVersion(version: unknown, field: string): number {
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 必须是大于等于 1 的整数`,
    });
  }
  return version;
}

function edgeCompositeKey(
  fromNodeId: string,
  toNodeId: string,
  branchKey: string | null | undefined,
): string {
  return `${fromNodeId}|${toNodeId}|${branchKey ?? ""}`;
}

function isArchivedOrchestrationNode(
  node: Pick<OrchestrationNode, "config"> | null | undefined,
): boolean {
  const cfg = node?.config;
  return (
    typeof cfg === "object" &&
    cfg !== null &&
    !Array.isArray(cfg) &&
    (cfg as Record<string, unknown>).__archived === true
  );
}

function stripArchivedFlag(
  config: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return {};
  }
  const copy: Record<string, unknown> = { ...config };
  delete copy.__archived;
  return copy;
}

/**
 * W49-5-ORCH-BE · 编排图不可变版本快照、语义 Diff 与一键安全回滚服务。
 *
 * 核心不变量：
 *  1. 快照行一经落盘严格不可变（只追加新 `version`，永不覆写历史修订）；
 *  2. 快照与回滚都在图级事务 advisory lock（`orchgraph:<graphId>`）下执行，与
 *     `OrchestrationService.addEdge` 互斥，杜绝并发拓扑撕裂；
 *  3. 回滚永远将 `orchestration_graph.version` 单调递增至 `newVersion`（`>= previousVersion + 1`），
 *     不修改/不取消既有 `orchestration_run` / `orchestration_node_run`；
 *  4. 已有 `nodeKey` 就地更新（保住 `orchestration_node.id` 与历史/在途 `node_run.node_id` 外键），
 *     多余节点仅在无 `orchestration_node_run` 引用时物理删除，确保绝不破坏运行中历史版本实例。
 */
@Injectable()
export class OrchestrationRevisionsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private toRevisionItemDto(
    row: OrchestrationGraphRevision,
  ): OrchestrationGraphRevisionItemDto {
    const parsed = parseGraphRevisionSnapshot(row.snapshotJson);
    return {
      id: row.id,
      graphId: row.graphId,
      version: Number(row.version),
      changeNote: row.changeNote ?? null,
      actorUserId: row.actorUserId ?? null,
      nodeCount: parsed.nodes.length,
      edgeCount: parsed.edges.length,
      createdAt: toIsoString(row.createdAt),
    };
  }

  private async lockGraph(
    manager: EntityManager,
    graphId: string,
  ): Promise<void> {
    await manager.query(GRAPH_LOCK_SQL, [`${GRAPH_LOCK_PREFIX}${graphId}`]);
  }

  /**
   * 为当前编排图落盘不可变版本快照（自动读取当前节点与边）。
   *
   * 若当前 `graph.version` 尚无修订快照，则直接以 `graph.version` 落盘；
   * 若该版本号已落盘过快照（例如编辑了节点/边但未递增 `graph.version`），
   * 则在同事务内将图版本单调递增至 `latest.version + 1` 后落盘新快照。
   */
  async createSnapshot(
    graphId: string,
    dto: CreateOrchestrationRevisionSnapshotDto = {},
    actorUserId: number | null = null,
  ): Promise<OrchestrationGraphRevisionItemDto> {
    const changeNote = normalizeChangeNote(dto?.changeNote);

    return this.dataSource.transaction(async (manager) => {
      await this.lockGraph(manager, graphId);

      const graphRepo = manager.getRepository(OrchestrationGraph);
      const nodeRepo = manager.getRepository(OrchestrationNode);
      const edgeRepo = manager.getRepository(OrchestrationEdge);
      const revRepo = manager.getRepository(OrchestrationGraphRevision);

      const graph = await graphRepo.findOne({ where: { id: graphId } });
      if (!graph) {
        throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
      }

      const [nodes, edges, latest] = await Promise.all([
        nodeRepo.find({
          where: { graphId },
          order: { createdAt: "ASC", id: "ASC" },
        }),
        edgeRepo.find({
          where: { graphId },
          order: { createdAt: "ASC", id: "ASC" },
        }),
        revRepo.findOne({
          where: { graphId },
          order: { version: "DESC" },
        }),
      ]);

      const now = new Date();
      let targetVersion = Number(graph.version);
      if (latest && Number(latest.version) >= targetVersion) {
        targetVersion = Number(latest.version) + 1;
        await graphRepo.update(
          { id: graphId },
          { version: targetVersion, updatedAt: now },
        );
      }

      const activeNodes = nodes.filter(
        (node) => !isArchivedOrchestrationNode(node),
      );
      const archivedNodeIds = new Set(
        nodes.filter(isArchivedOrchestrationNode).map((node) => node.id),
      );
      const activeEdges =
        archivedNodeIds.size === 0
          ? edges
          : edges.filter(
              (edge) =>
                !archivedNodeIds.has(edge.fromNodeId) &&
                !archivedNodeIds.has(edge.toNodeId),
            );

      const snapshotDoc = buildGraphExportDocument(
        { ...graph, version: targetVersion },
        activeNodes,
        activeEdges,
        now,
      );
      const snapshotJson = snapshotDoc as unknown as Record<string, unknown>;
      const revisionId = randomUUID();

      await manager.insert(OrchestrationGraphRevision, {
        id: revisionId,
        graphId,
        version: targetVersion,
        snapshotJson,
        changeNote,
        actorUserId,
        createdAt: now,
      });

      return {
        id: revisionId,
        graphId,
        version: targetVersion,
        changeNote,
        actorUserId,
        nodeCount: snapshotDoc.nodes.length,
        edgeCount: snapshotDoc.edges.length,
        createdAt: now.toISOString(),
      };
    });
  }

  /**
   * 按 `version DESC` 返回指定编排图的修订快照历史列表。
   */
  async listRevisions(
    graphId: string,
  ): Promise<OrchestrationGraphRevisionListDto> {
    const graph = await this.dataSource
      .getRepository(OrchestrationGraph)
      .findOne({ where: { id: graphId } });
    if (!graph) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
    }

    const rows = await this.dataSource
      .getRepository(OrchestrationGraphRevision)
      .find({
        where: { graphId },
        order: { version: "DESC" },
      });

    return {
      graphId: graph.id,
      currentVersion: Number(graph.version),
      items: rows.map((row) => this.toRevisionItemDto(row)),
    };
  }

  /**
   * 计算两个已落盘修订版本之间的节点/边/SLA/`inputMapping` 语义差异与安全风险提示。
   * 支持正向对比（如 v1 -> v2）及回滚预览（如 v3 -> v1）。
   */
  async diffRevisions(
    graphId: string,
    fromVersion: number,
    toVersion: number,
  ): Promise<OrchestrationGraphRevisionDiffDto> {
    const from = assertPositiveVersion(fromVersion, "from");
    const to = assertPositiveVersion(toVersion, "to");

    const graph = await this.dataSource
      .getRepository(OrchestrationGraph)
      .findOne({ where: { id: graphId } });
    if (!graph) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
    }

    const revRepo = this.dataSource.getRepository(OrchestrationGraphRevision);
    const [fromRev, toRev] =
      from === to
        ? await revRepo
            .findOne({ where: { graphId, version: from } })
            .then((rev) => [rev, rev] as const)
        : await Promise.all([
            revRepo.findOne({ where: { graphId, version: from } }),
            revRepo.findOne({ where: { graphId, version: to } }),
          ]);

    if (!fromRev) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `编排图版本快照 v${from} 不存在`,
      });
    }
    if (!toRev) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `编排图版本快照 v${to} 不存在`,
      });
    }

    const diff = diffGraphSnapshots(fromRev.snapshotJson, toRev.snapshotJson);
    return {
      graphId: graph.id,
      fromVersion: from,
      toVersion: to,
      ...diff,
    };
  }

  /**
   * 在单一事务内安全回滚编排图至目标历史快照版本：
   *  1. 校验目标快照完整性与无环性（复用 `validateOrchestrationGraphDraft`）；
   *  2. 将 `orchestration_graph.version` 单调递增至 `newVersion`（`>= previousVersion + 1`），
   *     保持历史/运行中实例的 `graph_version` 锁不被覆盖；
   *  3. 按 `nodeKey` 就地更新共有节点、插入缺失节点、同步边集，仅物理清理无 `node_run`
   *     引用的多余节点，避免外键冲突或破坏运行中实例；
   *  4. 落盘一条 `version = newVersion` 的新不可变快照，形成完整可审计回滚轨迹。
   */
  async rollbackToVersion(
    graphId: string,
    targetVersion: number,
    dto: RollbackOrchestrationRevisionDto = {},
    actorUserId: number | null = null,
  ): Promise<RollbackOrchestrationRevisionResultDto> {
    const target = assertPositiveVersion(targetVersion, "version");
    const changeNote =
      normalizeChangeNote(dto?.changeNote) ?? `回滚至版本 v${target}`;

    return this.dataSource.transaction(async (manager) => {
      await this.lockGraph(manager, graphId);

      const graphRepo = manager.getRepository(OrchestrationGraph);
      const nodeRepo = manager.getRepository(OrchestrationNode);
      const edgeRepo = manager.getRepository(OrchestrationEdge);
      const nodeRunRepo = manager.getRepository(OrchestrationNodeRun);
      const revRepo = manager.getRepository(OrchestrationGraphRevision);

      const graph = await graphRepo.findOne({ where: { id: graphId } });
      if (!graph) {
        throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
      }

      const targetRev = await revRepo.findOne({
        where: { graphId, version: target },
      });
      if (!targetRev) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `编排图版本快照 v${target} 不存在`,
        });
      }

      const parsed = parseGraphRevisionSnapshot(targetRev.snapshotJson);
      const validation = validateOrchestrationGraphDraft({
        name: parsed.graphMeta.name ?? graph.name,
        spec: parsed.graphMeta.spec,
        inputSchema: parsed.graphMeta.inputSchema,
        nodes: parsed.nodes,
        edges: parsed.edges,
      });
      if (!validation.valid) {
        const detail = validation.errors.map((e) => e.message).join("; ");
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `目标快照 v${target} 拓扑校验失败，已拒绝回滚：${detail}`,
        });
      }

      const [latestRev, currentNodes, currentEdges] = await Promise.all([
        revRepo.findOne({ where: { graphId }, order: { version: "DESC" } }),
        nodeRepo.find({
          where: { graphId },
          order: { createdAt: "ASC", id: "ASC" },
        }),
        edgeRepo.find({
          where: { graphId },
          order: { createdAt: "ASC", id: "ASC" },
        }),
      ]);

      const previousVersion = Number(graph.version);
      const newVersion =
        Math.max(previousVersion, Number(latestRev?.version ?? 0)) + 1;
      const now = new Date();

      // 1. 按 nodeKey 就地更新共有节点（保住 UUID 与运行实例外键），缺失节点执行插入
      const currentNodeByKey = new Map(
        currentNodes.map((node) => [node.nodeKey, node]),
      );
      const targetNodeIdByKey = new Map<string, string>();
      const restoredNodeEntities: OrchestrationNode[] = [];

      for (const snapNode of parsed.nodes) {
        const cleanedConfig = stripArchivedFlag(snapNode.config);
        const existing = currentNodeByKey.get(snapNode.nodeKey);
        if (existing) {
          await nodeRepo.update(
            { id: existing.id },
            {
              nodeType: snapNode.nodeType,
              joinPolicy: snapNode.joinPolicy,
              config: cleanedConfig,
              slaMs: snapNode.slaMs,
              maxAttempts: snapNode.maxAttempts,
            },
          );
          targetNodeIdByKey.set(snapNode.nodeKey, existing.id);
          restoredNodeEntities.push({
            ...existing,
            nodeType: snapNode.nodeType,
            joinPolicy: snapNode.joinPolicy,
            config: cleanedConfig,
            slaMs: snapNode.slaMs,
            maxAttempts: snapNode.maxAttempts,
          });
        } else {
          const newNodeId = randomUUID();
          await manager.insert(OrchestrationNode, {
            id: newNodeId,
            graphId,
            nodeKey: snapNode.nodeKey,
            nodeType: snapNode.nodeType,
            joinPolicy: snapNode.joinPolicy,
            config: cleanedConfig,
            slaMs: snapNode.slaMs,
            maxAttempts: snapNode.maxAttempts,
          });
          targetNodeIdByKey.set(snapNode.nodeKey, newNodeId);
          restoredNodeEntities.push({
            id: newNodeId,
            graphId,
            nodeKey: snapNode.nodeKey,
            nodeType: snapNode.nodeType,
            joinPolicy: snapNode.joinPolicy,
            config: cleanedConfig,
            slaMs: snapNode.slaMs,
            maxAttempts: snapNode.maxAttempts,
            createdAt: now,
          });
        }
      }

      // 2. 同步边集：匹配边就地更新、新增边插入、过期边删除
      const existingEdgeByKey = new Map(
        currentEdges.map((edge) => [
          edgeCompositeKey(edge.fromNodeId, edge.toNodeId, edge.branchKey),
          edge,
        ]),
      );
      const desiredEdgeKeys = new Set<string>();
      const restoredEdgeEntities: OrchestrationEdge[] = [];

      for (const snapEdge of parsed.edges) {
        const fromNodeId = targetNodeIdByKey.get(snapEdge.fromNodeKey);
        const toNodeId = targetNodeIdByKey.get(snapEdge.toNodeKey);
        if (!fromNodeId || !toNodeId) {
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: `目标快照 v${target} 存在无法解析的边端点（${snapEdge.fromNodeKey} -> ${snapEdge.toNodeKey}）`,
          });
        }
        const composite = edgeCompositeKey(
          fromNodeId,
          toNodeId,
          snapEdge.branchKey,
        );
        desiredEdgeKeys.add(composite);

        const existingEdge = existingEdgeByKey.get(composite);
        if (existingEdge) {
          const changed =
            !deepEqualJson(existingEdge.condition ?? {}, snapEdge.condition) ||
            !deepEqualJson(
              existingEdge.inputMapping ?? {},
              snapEdge.inputMapping,
            );
          if (changed) {
            await edgeRepo.update(
              { id: existingEdge.id },
              {
                condition: snapEdge.condition,
                inputMapping: snapEdge.inputMapping,
              },
            );
          }
          restoredEdgeEntities.push({
            ...existingEdge,
            condition: snapEdge.condition,
            inputMapping: snapEdge.inputMapping,
          });
        } else {
          const newEdgeId = randomUUID();
          await manager.insert(OrchestrationEdge, {
            id: newEdgeId,
            graphId,
            fromNodeId,
            toNodeId,
            branchKey: snapEdge.branchKey,
            condition: snapEdge.condition,
            inputMapping: snapEdge.inputMapping,
          });
          restoredEdgeEntities.push({
            id: newEdgeId,
            graphId,
            fromNodeId,
            toNodeId,
            branchKey: snapEdge.branchKey,
            condition: snapEdge.condition,
            inputMapping: snapEdge.inputMapping,
            createdAt: now,
          });
        }
      }

      const obsoleteEdgeIds = currentEdges
        .filter(
          (edge) =>
            !desiredEdgeKeys.has(
              edgeCompositeKey(edge.fromNodeId, edge.toNodeId, edge.branchKey),
            ),
        )
        .map((edge) => edge.id);
      if (obsoleteEdgeIds.length > 0) {
        await edgeRepo.delete({ id: In(obsoleteEdgeIds), graphId });
      }

      // 3. 安全清理多余节点：
      //    - 未被 node_run 引用的节点直接物理删除；
      //    - 已被运行中或历史 node_run 外键引用的节点保留行并标记 `config.__archived = true`，
      //      避免破坏 FK，同时防止其成为入度为 0 的幽灵根节点被 `startRun()` / `getGraph()` / `createSnapshot()` 选中。
      const targetKeySet = new Set(parsed.nodes.map((node) => node.nodeKey));
      const extraNodes = currentNodes.filter(
        (node) => !targetKeySet.has(node.nodeKey),
      );
      if (extraNodes.length > 0) {
        const extraIds = extraNodes.map((node) => node.id);
        const referencedRuns = await nodeRunRepo.find({
          where: { nodeId: In(extraIds) },
          select: { nodeId: true },
        });
        const referencedIds = new Set(referencedRuns.map((run) => run.nodeId));
        const deletableIds = extraIds.filter((id) => !referencedIds.has(id));
        if (deletableIds.length > 0) {
          await nodeRepo.delete({ id: In(deletableIds), graphId });
        }
        const archivedNodes = extraNodes.filter((node) =>
          referencedIds.has(node.id),
        );
        for (const ghostNode of archivedNodes) {
          const baseConfig =
            ghostNode.config &&
            typeof ghostNode.config === "object" &&
            !Array.isArray(ghostNode.config)
              ? ghostNode.config
              : {};
          await nodeRepo.update(
            { id: ghostNode.id },
            {
              config: {
                ...baseConfig,
                __archived: true,
              },
            },
          );
        }
      }

      // 4. 升级编排图主版本并同步元信息
      const restoredName = parsed.graphMeta.name ?? graph.name;
      await graphRepo.update(
        { id: graphId },
        {
          version: newVersion,
          name: restoredName,
          spec: parsed.graphMeta.spec,
          inputSchema: parsed.graphMeta.inputSchema,
          updatedAt: now,
        },
      );

      // 5. 落盘回滚后的新不可变快照（version = newVersion）
      const nextGraphState: OrchestrationGraph = {
        ...graph,
        version: newVersion,
        name: restoredName,
        spec: parsed.graphMeta.spec,
        inputSchema: parsed.graphMeta.inputSchema,
        updatedAt: now,
      };
      const newSnapshotDoc = buildGraphExportDocument(
        nextGraphState,
        restoredNodeEntities,
        restoredEdgeEntities,
        now,
      );
      const revisionId = randomUUID();
      await manager.insert(OrchestrationGraphRevision, {
        id: revisionId,
        graphId,
        version: newVersion,
        snapshotJson: newSnapshotDoc as unknown as Record<string, unknown>,
        changeNote,
        actorUserId,
        createdAt: now,
      });

      return {
        graphId: graph.id,
        previousVersion,
        rolledBackToVersion: target,
        newVersion,
        revisionId,
        restoredNodeCount: parsed.nodes.length,
        restoredEdgeCount: parsed.edges.length,
        createdAt: now.toISOString(),
      };
    });
  }
}
