import { randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  type Repository,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { OrchestrationEdge } from "../orchestration/entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../orchestration/entities/orchestration-graph.entity";
import { OrchestrationNode } from "../orchestration/entities/orchestration-node.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  GRAPH_NAME_MAX_LENGTH,
  MAX_STRUCTURED_CONTEXT_BYTES,
  buildDelegationGraphBlueprint,
  capText,
  isPlainJsonObject,
  mapSavedEdgeToDto,
  mapSavedNodeToDto,
  normalizeDeliverableIds,
  normalizeStructuredContext,
  sortChainRows,
} from "./delegation-graph-blueprint.util";
import type {
  AttachDelegationHandoffDto,
  DelegationGraphEdgeDto,
  DelegationGraphNodeDto,
  DelegationGraphPreviewDto,
  DelegationHandoffStateDto,
  SaveDelegationChainAsGraphDto,
  SavedDelegationGraphDto,
} from "./dto/delegation-handoff.dto";
import { EmployeeDelegation } from "./entities/employee-delegation.entity";

const AUDIT_RESOURCE = "employee-delegation";
const AUDIT_ACTION_SAVE_AS_GRAPH = "employee-delegation.save-as-graph";
const AUDIT_ACTION_ATTACH_HANDOFF = "employee-delegation.attach-handoff";

interface LoadedDelegationChain {
  canonicalRootId: string;
  rootRow: EmployeeDelegation;
  effectiveRows: EmployeeDelegation[];
  employeeNameById: Map<string, string>;
}

/**
 * W46-6（MA-F3）跨员工委派交付物交接契约 & 委派链一键固化为多员工编排图服务。
 *
 * 刻意独立于 `EmployeeDelegationService`（避免既有状态机服务继续膨胀），
 * 仅承担三项职责：
 *  1. `attachHandoffDeliverables`：在发起/接手/收尾委派时挂载交付物引用与结构化上下文；
 *  2. `previewChainAsGraph`：把整条委派链无副作用预览为多员工编排图蓝图（节点 + 交接边）；
 *  3. `saveChainAsGraph`：事务内落库 `orchestration_graph` + 节点 + 边，并回写 `saved_graph_id`。
 */
@Injectable()
export class DelegationToGraphService {
  private readonly logger = new Logger(DelegationToGraphService.name);

  constructor(
    @InjectRepository(EmployeeDelegation)
    private readonly delegations: Repository<EmployeeDelegation>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  /** 预览以 `rootDelegationId` 为根的完整委派链对应的编排图结构（只读无副作用）。 */
  async previewChainAsGraph(
    rootDelegationId: string,
    viewer: AuthUser,
  ): Promise<DelegationGraphPreviewDto> {
    const chain = await this.loadChainForViewer(rootDelegationId, viewer);
    const blueprint = buildDelegationGraphBlueprint(
      chain.effectiveRows,
      chain.employeeNameById,
      chain.canonicalRootId,
    );

    return {
      rootDelegationId: chain.canonicalRootId,
      savedGraphId: chain.rootRow.savedGraphId ?? null,
      suggestedName: blueprint.suggestedName,
      ownerEmployeeId: blueprint.ownerEmployeeId,
      nodeCount: blueprint.nodes.length,
      edgeCount: blueprint.edges.length,
      nodes: blueprint.nodes,
      edges: blueprint.edges,
      delegations: blueprint.delegations,
    };
  }

  /**
   * 将已跑通的委派链一键固化为可复用的 `OrchestrationGraph` 模板（单事务落库）。
   * 若该链此前已固化，则幂等返回既有编排图（`alreadySaved: true`），不产生重复图。
   */
  async saveChainAsGraph(
    rootDelegationId: string,
    dto: SaveDelegationChainAsGraphDto,
    viewer: AuthUser,
  ): Promise<SavedDelegationGraphDto> {
    const chain = await this.loadChainForViewer(rootDelegationId, viewer);
    const blueprint = buildDelegationGraphBlueprint(
      chain.effectiveRows,
      chain.employeeNameById,
      chain.canonicalRootId,
    );
    const customName = dto.name?.trim();
    const graphName = customName
      ? capText(customName, GRAPH_NAME_MAX_LENGTH)
      : blueprint.suggestedName;
    const description = dto.description?.trim() || null;

    let result: SavedDelegationGraphDto;
    try {
      result = await this.dataSource.transaction(async (manager) => {
        const existing = await this.findExistingGraph(
          manager,
          chain.rootRow.savedGraphId,
          blueprint.dedupeKey,
        );
        if (existing) {
          if (chain.rootRow.savedGraphId !== existing.id) {
            await this.markSavedGraphId(manager, chain.rootRow.id, existing.id);
          }
          return this.hydrateSavedGraph(manager, existing, true);
        }

        const graphId = randomUUID();
        const spec: Record<string, unknown> = {
          source: "delegation_chain",
          rootDelegationId: chain.canonicalRootId,
          delegationIds: blueprint.delegations.map((d) => d.delegationId),
          ...(description ? { description } : {}),
          generatedAt: new Date().toISOString(),
        };

        await manager.insert(OrchestrationGraph, {
          id: graphId,
          name: graphName,
          version: 1,
          ownerEmployeeId: blueprint.ownerEmployeeId,
          spec,
          status: "active",
          dedupeKey: blueprint.dedupeKey,
          createdBy: viewer.id,
        });

        const nodeIdByKey = new Map<string, string>();
        const savedNodes: DelegationGraphNodeDto[] = [];
        const nodeInserts: Array<Partial<OrchestrationNode>> = [];

        for (const nodePreview of blueprint.nodes) {
          const nodeId = randomUUID();
          nodeIdByKey.set(nodePreview.nodeKey, nodeId);
          nodeInserts.push({
            id: nodeId,
            graphId,
            nodeKey: nodePreview.nodeKey,
            nodeType: nodePreview.nodeType,
            joinPolicy: null,
            config: nodePreview.config,
            slaMs: null,
            maxAttempts: 1,
          });
          savedNodes.push({
            ...nodePreview,
            id: nodeId,
          });
        }
        if (nodeInserts.length > 0) {
          await manager.insert(OrchestrationNode, nodeInserts);
        }

        const savedEdges: DelegationGraphEdgeDto[] = [];
        const edgeInserts: Array<Partial<OrchestrationEdge>> = [];
        for (const edgePreview of blueprint.edges) {
          const fromNodeId = nodeIdByKey.get(edgePreview.fromNodeKey);
          const toNodeId = nodeIdByKey.get(edgePreview.toNodeKey);
          if (!fromNodeId || !toNodeId) continue;
          const edgeId = randomUUID();
          edgeInserts.push({
            id: edgeId,
            graphId,
            fromNodeId,
            toNodeId,
            branchKey: edgePreview.branchKey,
            condition: edgePreview.condition,
          });
          savedEdges.push({
            ...edgePreview,
            id: edgeId,
            fromNodeId,
            toNodeId,
          });
        }
        if (edgeInserts.length > 0) {
          await manager.insert(OrchestrationEdge, edgeInserts);
        }

        await this.markSavedGraphId(manager, chain.rootRow.id, graphId);

        return {
          graphId,
          name: graphName,
          version: 1,
          ownerEmployeeId: blueprint.ownerEmployeeId,
          alreadySaved: false,
          nodeCount: savedNodes.length,
          edgeCount: savedEdges.length,
          nodes: savedNodes,
          edges: savedEdges,
        };
      });
    } catch (err: unknown) {
      // 并发重复点击固化时命中 uq_orch_graph_dedupe：回读已落库图幂等返回。
      if (!isUniqueViolation(err)) throw err;
      result = await this.dataSource.transaction(async (manager) => {
        const existing = await this.findExistingGraph(
          manager,
          chain.rootRow.savedGraphId,
          blueprint.dedupeKey,
        );
        if (!existing) throw err;
        await this.markSavedGraphId(manager, chain.rootRow.id, existing.id);
        return this.hydrateSavedGraph(manager, existing, true);
      });
    }

    await this.writeAudit(
      AUDIT_ACTION_SAVE_AS_GRAPH,
      chain.rootRow.id,
      viewer,
      {
        graphId: result.graphId,
        name: result.name,
        nodeCount: result.nodeCount,
        edgeCount: result.edgeCount,
        alreadySaved: result.alreadySaved,
      },
    );

    return result;
  }

  /**
   * 挂载委派交付物引用与结构化 JSON 上下文（发起人 / 委派双端授权人 / ADMIN 可调用）。
   * 使用 version 乐观锁条件写，拒绝已拒绝/已撤回委派。
   */
  async attachHandoffDeliverables(
    delegationId: string,
    dto: AttachDelegationHandoffDto,
    viewer: AuthUser,
  ): Promise<DelegationHandoffStateDto> {
    const row = await this.delegations.findOne({ where: { id: delegationId } });
    if (!row) {
      throw new AppError(ErrorCode.DELEGATION_NOT_FOUND, { delegationId });
    }
    await this.assertCanMutateHandoff(row, viewer);

    if (row.status === "rejected" || row.status === "cancelled") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }

    const hasDeliverables = dto.deliverableIds !== undefined;
    const hasContext = dto.structuredContext !== undefined;
    const hasSession = dto.sourceSessionId !== undefined;
    if (!hasDeliverables && !hasContext && !hasSession) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "至少提供一个交接字段（deliverableIds / structuredContext / sourceSessionId）",
      });
    }

    let nextDeliverableIds: string[] | undefined;
    if (hasDeliverables) {
      if (!Array.isArray(dto.deliverableIds)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "deliverableIds 必须是字符串数组",
        });
      }
      nextDeliverableIds = normalizeDeliverableIds(dto.deliverableIds);
    }

    let nextStructuredContext: Record<string, unknown> | undefined;
    if (hasContext) {
      if (!isPlainJsonObject(dto.structuredContext)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "structuredContext 必须是 JSON 对象",
        });
      }
      const bytes = Buffer.byteLength(
        JSON.stringify(dto.structuredContext),
        "utf8",
      );
      if (bytes > MAX_STRUCTURED_CONTEXT_BYTES) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `structuredContext 体积超限（最大 ${MAX_STRUCTURED_CONTEXT_BYTES} 字节）`,
        });
      }
      nextStructuredContext = dto.structuredContext;
    }

    const nextSourceSessionId = hasSession
      ? dto.sourceSessionId?.trim() || null
      : undefined;

    const result = await this.delegations.update(
      { id: row.id, version: row.version },
      {
        ...(nextDeliverableIds !== undefined
          ? { deliverableIds: nextDeliverableIds }
          : {}),
        ...(nextStructuredContext !== undefined
          ? { structuredContext: nextStructuredContext }
          : {}),
        ...(nextSourceSessionId !== undefined
          ? { sourceSessionId: nextSourceSessionId }
          : {}),
        version: () => "version + 1",
      },
    );
    if ((result.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }

    const updated =
      (await this.delegations.findOne({ where: { id: row.id } })) ?? row;

    await this.writeAudit(AUDIT_ACTION_ATTACH_HANDOFF, row.id, viewer, {
      deliverableCount: normalizeDeliverableIds(updated.deliverableIds).length,
      contextKeys: Object.keys(
        normalizeStructuredContext(updated.structuredContext),
      ),
      sourceSessionId: updated.sourceSessionId ?? null,
    });

    return {
      delegationId: updated.id,
      deliverableIds: normalizeDeliverableIds(
        nextDeliverableIds ?? updated.deliverableIds,
      ),
      structuredContext: normalizeStructuredContext(
        nextStructuredContext ?? updated.structuredContext,
      ),
      sourceSessionId:
        nextSourceSessionId !== undefined
          ? nextSourceSessionId
          : (updated.sourceSessionId ?? null),
      savedGraphId: updated.savedGraphId ?? null,
      updatedAt: updated.updatedAt ?? new Date(),
    };
  }

  // ── 内部读取与权限收口 ──────────────────────────────────────────────────

  private async loadChainForViewer(
    rootDelegationId: string,
    viewer: AuthUser,
  ): Promise<LoadedDelegationChain> {
    const anchor = await this.delegations.findOne({
      where: { id: rootDelegationId },
    });

    let canonicalRootId: string;
    let rawRows: EmployeeDelegation[];
    if (anchor) {
      canonicalRootId = anchor.rootId ?? anchor.id;
      rawRows = await this.delegations.find({
        where: [{ rootId: canonicalRootId }, { id: canonicalRootId }],
      });
      if (!rawRows.some((r) => r.id === anchor.id)) {
        rawRows.push(anchor);
      }
    } else {
      canonicalRootId = rootDelegationId;
      rawRows = await this.delegations.find({
        where: { rootId: rootDelegationId },
      });
    }

    const deduped = [...new Map(rawRows.map((r) => [r.id, r])).values()];
    if (deduped.length === 0) {
      throw new AppError(ErrorCode.DELEGATION_NOT_FOUND, {
        delegationId: rootDelegationId,
      });
    }

    await this.assertCanAccessChain(deduped, viewer);

    // 若链内存在有效步骤，则自动滤除历史已拒绝/已撤回分支，避免污染固化模板。
    const activeRows = deduped.filter(
      (r) => r.status !== "rejected" && r.status !== "cancelled",
    );
    const effectiveRows = sortChainRows(
      activeRows.length > 0 ? activeRows : deduped,
      canonicalRootId,
    );
    const rootRow =
      deduped.find((r) => r.id === canonicalRootId) ?? effectiveRows[0];

    const employeeIds = [
      ...new Set(
        effectiveRows.flatMap((r) => [r.fromEmployeeId, r.toEmployeeId]),
      ),
    ];
    const employeeRows =
      employeeIds.length > 0
        ? await this.employees.find({ where: { id: In(employeeIds) } })
        : [];
    const employeeNameById = new Map(employeeRows.map((e) => [e.id, e.name]));

    return {
      canonicalRootId,
      rootRow,
      effectiveRows,
      employeeNameById,
    };
  }

  private isAdmin(user: AuthUser): boolean {
    return user.role === UserRole.ADMIN;
  }

  private async grantedEmployeeIds(userId: number): Promise<Set<string>> {
    const grants = await this.grants.find({
      where: { userId, principalKind: "user", status: "active" },
    });
    const now = Date.now();
    return new Set(
      grants
        .filter((g) => !g.expiryAt || g.expiryAt.getTime() > now)
        .map((g) => g.employeeId),
    );
  }

  private async assertCanAccessChain(
    rows: EmployeeDelegation[],
    viewer: AuthUser,
  ): Promise<void> {
    if (this.isAdmin(viewer)) return;
    if (
      rows.some(
        (r) => r.fromUserId === viewer.id || r.decidedByUserId === viewer.id,
      )
    ) {
      return;
    }
    const granted = await this.grantedEmployeeIds(viewer.id);
    const participant = rows.some(
      (r) => granted.has(r.fromEmployeeId) || granted.has(r.toEmployeeId),
    );
    if (!participant) {
      throw new AppError(ErrorCode.DELEGATION_FORBIDDEN);
    }
  }

  private async assertCanMutateHandoff(
    row: EmployeeDelegation,
    viewer: AuthUser,
  ): Promise<void> {
    if (this.isAdmin(viewer)) return;
    if (row.fromUserId === viewer.id) return;
    const granted = await this.grantedEmployeeIds(viewer.id);
    if (granted.has(row.fromEmployeeId) || granted.has(row.toEmployeeId)) {
      return;
    }
    throw new AppError(ErrorCode.DELEGATION_FORBIDDEN);
  }

  // ── 内部图落库与回读辅助 ────────────────────────────────────────────────

  private async findExistingGraph(
    manager: EntityManager,
    savedGraphId: string | null | undefined,
    dedupeKey: string,
  ): Promise<OrchestrationGraph | null> {
    const graphRepo = manager.getRepository(OrchestrationGraph);
    if (savedGraphId) {
      const byId = await graphRepo.findOne({ where: { id: savedGraphId } });
      if (byId) return byId;
    }
    return graphRepo.findOne({ where: { dedupeKey } });
  }

  private async markSavedGraphId(
    manager: EntityManager,
    delegationId: string,
    graphId: string,
  ): Promise<void> {
    // 仅在 saved_graph_id 尚未绑定时条件回写，防并发覆盖。
    await manager.update(
      EmployeeDelegation,
      { id: delegationId, savedGraphId: IsNull() },
      { savedGraphId: graphId, version: () => "version + 1" },
    );
  }

  private async hydrateSavedGraph(
    manager: EntityManager,
    graph: OrchestrationGraph,
    alreadySaved: boolean,
  ): Promise<SavedDelegationGraphDto> {
    const [nodeRows, edgeRows] = await Promise.all([
      manager.getRepository(OrchestrationNode).find({
        where: { graphId: graph.id },
        order: { createdAt: "ASC", id: "ASC" },
      }),
      manager.getRepository(OrchestrationEdge).find({
        where: { graphId: graph.id },
        order: { createdAt: "ASC", id: "ASC" },
      }),
    ]);

    const nodes = nodeRows.map((n, idx) => mapSavedNodeToDto(n, idx + 1));
    const nodeKeyById = new Map(nodeRows.map((n) => [n.id, n.nodeKey]));
    const edges = edgeRows.map((e) => mapSavedEdgeToDto(e, nodeKeyById));

    return {
      graphId: graph.id,
      name: graph.name,
      version: graph.version,
      ownerEmployeeId: graph.ownerEmployeeId,
      alreadySaved,
      nodeCount: nodes.length,
      edgeCount: edges.length,
      nodes,
      edges,
    };
  }

  private async writeAudit(
    action: string,
    delegationId: string,
    viewer: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: viewer.id,
        username: viewer.username,
        action,
        resource: AUDIT_RESOURCE,
        resourceId: delegationId,
        detail,
        result: "success",
      });
    } catch (err) {
      this.logger.warn(
        `audit ${action} ${delegationId} failed: ${String((err as Error)?.message ?? err)}`,
      );
    }
  }
}
