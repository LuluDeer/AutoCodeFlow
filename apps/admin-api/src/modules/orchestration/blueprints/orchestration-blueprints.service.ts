import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, type EntityManager, In, type Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../../common/utils/pg-unique-violation.util";
import { type AuditLogPayload, AuditService } from "../../audit/audit.service";
import { Employee } from "../../employee/entities/employee.entity";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import { validateOrchestrationGraphDraft } from "../graph-tools/orchestration-graph-validator.util";
import { isObject } from "../join/orchestration-shared.util";
import {
  BLUEPRINT_CATEGORIES,
  type BlueprintRoleSlot,
  type OrchestrationBlueprintDefinition,
  findBuiltinBlueprintBySlug,
  isBlueprintCategory,
  listBuiltinBlueprints,
} from "./blueprints.catalog";
import type {
  InstantiateOrchestrationBlueprintDto,
  InstantiateOrchestrationBlueprintResponseDto,
  ListOrchestrationBlueprintsQueryDto,
  OrchestrationBlueprintDetailDto,
  OrchestrationBlueprintListResponseDto,
} from "./dto/orchestration-blueprints.dto";

export const AUDIT_ACTION_BLUEPRINT_INSTANTIATE =
  "orchestration.blueprint.instantiate";

const GRAPH_NAME_MAX_LENGTH = 128;
const DEDUPE_KEY_MAX_LENGTH = 256;
const DESCRIPTION_MAX_LENGTH = 1000;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 5;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

interface NormalizedRoleBinding {
  employeeId: string;
  maxAttempts?: number;
}

interface NormalizedActor {
  userId?: number;
  username?: string;
}

interface MaterializedBlueprintNode {
  nodeKey: string;
  nodeType: OrchestrationNode["nodeType"];
  joinPolicy: OrchestrationNode["joinPolicy"];
  config: Record<string, unknown>;
  slaMs: number | null;
  maxAttempts: number;
}

interface PersistedInstantiationOutcome {
  response: InstantiateOrchestrationBlueprintResponseDto;
  idempotentReplay: boolean;
}

function toBlueprintDto(
  blueprint: OrchestrationBlueprintDefinition,
): OrchestrationBlueprintDetailDto {
  return {
    id: blueprint.id,
    slug: blueprint.slug,
    name: blueprint.name,
    category: blueprint.category,
    description: blueprint.description,
    replanPolicy: { ...blueprint.replanPolicy },
    roleSlots: blueprint.roleSlots.map((slot) => ({
      slotKey: slot.slotKey,
      displayName: slot.displayName,
      responsibility: slot.responsibility,
      recommendedCognitiveSlot: slot.recommendedCognitiveSlot,
      defaultNodeType: slot.defaultNodeType,
      requiredCapabilities: [...slot.requiredCapabilities],
    })),
    nodes: blueprint.nodes.map((node) => ({
      nodeKey: node.nodeKey,
      nodeType: node.nodeType,
      roleSlotKey: node.roleSlotKey ?? null,
      joinPolicy: node.joinPolicy ?? null,
      slaMs: node.slaMs ?? null,
      maxAttempts: node.maxAttempts ?? 1,
      config: { ...node.config },
    })),
    edges: blueprint.edges.map((edge) => ({
      fromNodeKey: edge.fromNodeKey,
      toNodeKey: edge.toNodeKey,
      branchKey: edge.branchKey ?? null,
      ...(edge.condition ? { condition: { ...edge.condition } } : {}),
      ...(edge.inputMapping ? { inputMapping: { ...edge.inputMapping } } : {}),
    })),
  };
}

function extractActor(actor?: RequestUser | null): NormalizedActor {
  if (!actor) return {};
  if (isApiKeyUser(actor)) {
    return {
      userId: actor.userId,
      username: `apiKey:${actor.keyPrefix}`,
    };
  }
  return {
    userId: actor.id,
    username: actor.username,
  };
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/**
 * 可复用多员工编排蓝图与角色绑定引擎。
 *
 * - 内置企业级蓝图目录由 `blueprints.catalog.ts` 声明，零数据库迁移；
 * - 实例化前完成角色槽位完整性、UUID 形态、`maxAttempts` 范围与
 *   `validateOrchestrationGraphDraft` 干跑校验；
 * - 单个 `DataSource.transaction` 内原子写入 `orchestration_graph` +
 *   `orchestration_node` + `orchestration_edge`，并按 `dedupeKey` 保证同蓝图幂等；
 * - 落库后写 `AuditService.log('orchestration.blueprint.instantiate')` 审计留痕。
 */
@Injectable()
export class OrchestrationBlueprintsService {
  private readonly logger = new Logger(OrchestrationBlueprintsService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee> | null = null,
  ) {}

  listBlueprints(
    query?: ListOrchestrationBlueprintsQueryDto,
  ): OrchestrationBlueprintListResponseDto {
    const rawCategory = query?.category;
    if (rawCategory !== undefined && rawCategory !== null) {
      if (!isBlueprintCategory(rawCategory)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `非法蓝图分类 "${String(rawCategory)}"，允许值：${BLUEPRINT_CATEGORIES.join(", ")}`,
        });
      }
      const items = listBuiltinBlueprints(rawCategory).map(toBlueprintDto);
      return { items, total: items.length };
    }

    const items = listBuiltinBlueprints().map(toBlueprintDto);
    return { items, total: items.length };
  }

  getBlueprintBySlug(slug: string): OrchestrationBlueprintDetailDto {
    const blueprint = this.requireBlueprint(slug);
    return toBlueprintDto(blueprint);
  }

  async instantiateBlueprint(
    slug: string,
    dto: InstantiateOrchestrationBlueprintDto,
    actor?: RequestUser | null,
  ): Promise<InstantiateOrchestrationBlueprintResponseDto> {
    const blueprint = this.requireBlueprint(slug);
    const normalizedInput = this.validateAndNormalizeRequest(blueprint, dto);
    const employeeNames = await this.lookupEmployeeNames([
      normalizedInput.ownerEmployeeId,
      ...Object.values(normalizedInput.roleBindings).map((b) => b.employeeId),
    ]);

    const spec: Record<string, unknown> = {
      source: "crew_blueprint",
      blueprintId: blueprint.id,
      blueprintSlug: blueprint.slug,
      blueprintCategory: blueprint.category,
      replanPolicy: { ...blueprint.replanPolicy },
      roleBindings: normalizedInput.roleBindings,
      ...(normalizedInput.description
        ? { description: normalizedInput.description }
        : {}),
      instantiatedAt: new Date().toISOString(),
    };

    const materializedNodes = this.materializeNodes(
      blueprint,
      normalizedInput.roleBindings,
      employeeNames,
    );

    const validation = validateOrchestrationGraphDraft({
      name: normalizedInput.name,
      spec,
      nodes: materializedNodes.map((node) => ({
        nodeKey: node.nodeKey,
        nodeType: node.nodeType,
        ...(node.joinPolicy ? { joinPolicy: node.joinPolicy } : {}),
        config: node.config,
        ...(node.slaMs !== null ? { slaMs: node.slaMs } : {}),
        maxAttempts: node.maxAttempts,
      })),
      edges: blueprint.edges.map((edge) => ({
        fromNodeKey: edge.fromNodeKey,
        toNodeKey: edge.toNodeKey,
        ...(edge.branchKey ? { branchKey: edge.branchKey } : {}),
        condition: edge.condition ?? {},
        ...(edge.inputMapping ? { inputMapping: edge.inputMapping } : {}),
      })),
    });

    if (!validation.valid) {
      const detail = validation.errors
        .map((issue) => `${issue.code}(${issue.path}): ${issue.message}`)
        .join("; ");
      throw new AppError(ErrorCode.VALIDATION_FAILED, { detail });
    }

    const normalizedActor = extractActor(actor);
    let outcome: PersistedInstantiationOutcome;

    try {
      outcome = await this.dataSource.transaction((manager) =>
        this.persistInTransaction(manager, {
          blueprint,
          name: normalizedInput.name,
          dedupeKey: normalizedInput.dedupeKey,
          ownerEmployeeId: normalizedInput.ownerEmployeeId,
          spec,
          nodes: materializedNodes,
          createdBy: normalizedActor.userId ?? null,
        }),
      );
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) {
        throw err;
      }
      outcome = await this.dataSource.transaction(async (manager) => {
        const existing = await manager.findOne(OrchestrationGraph, {
          where: { dedupeKey: normalizedInput.dedupeKey },
        });
        if (!existing) throw err;
        return this.resolveExistingByDedupe(manager, existing, blueprint);
      });
    }

    await this.writeAudit({
      userId: normalizedActor.userId,
      username: normalizedActor.username,
      action: AUDIT_ACTION_BLUEPRINT_INSTANTIATE,
      resource: "orchestration_graph",
      resourceId: outcome.response.graphId,
      result: "success",
      detail: {
        blueprintId: blueprint.id,
        blueprintSlug: blueprint.slug,
        blueprintCategory: blueprint.category,
        graphId: outcome.response.graphId,
        name: outcome.response.name,
        ownerEmployeeId: normalizedInput.ownerEmployeeId,
        dedupeKey: normalizedInput.dedupeKey,
        nodeCount: outcome.response.nodeCount,
        edgeCount: outcome.response.edgeCount,
        boundSlotKeys: Object.keys(normalizedInput.roleBindings),
        idempotentReplay: outcome.idempotentReplay,
      },
    });

    return outcome.response;
  }

  private requireBlueprint(slug: string): OrchestrationBlueprintDefinition {
    const blueprint = findBuiltinBlueprintBySlug(slug);
    if (!blueprint) {
      const display = typeof slug === "string" ? slug.trim() : "";
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `编排蓝图不存在：${display || "<empty>"}`,
      });
    }
    return blueprint;
  }

  private validateAndNormalizeRequest(
    blueprint: OrchestrationBlueprintDefinition,
    dto: InstantiateOrchestrationBlueprintDto,
  ): {
    name: string;
    dedupeKey: string;
    ownerEmployeeId: string;
    description: string | null;
    roleBindings: Record<string, NormalizedRoleBinding>;
  } {
    const errors: string[] = [];

    const rawName = typeof dto?.name === "string" ? dto.name.trim() : "";
    if (!rawName) {
      errors.push("name 必须是非空字符串");
    } else if (rawName.length > GRAPH_NAME_MAX_LENGTH) {
      errors.push(`name 长度不能超过 ${GRAPH_NAME_MAX_LENGTH}`);
    }

    const rawOwnerId =
      typeof dto?.ownerEmployeeId === "string"
        ? dto.ownerEmployeeId.trim()
        : "";
    if (!isUuidShape(rawOwnerId)) {
      errors.push("ownerEmployeeId 必须是有效的 UUID");
    }

    let dedupeKey: string;
    if (dto?.dedupeKey !== undefined && dto.dedupeKey !== null) {
      if (typeof dto.dedupeKey !== "string") {
        errors.push("dedupeKey 必须是字符串");
        dedupeKey = "";
      } else {
        const trimmed = dto.dedupeKey.trim();
        if (!trimmed) {
          dedupeKey = `blueprint:${blueprint.slug}:${randomUUID()}`;
        } else if (trimmed.length > DEDUPE_KEY_MAX_LENGTH) {
          errors.push(`dedupeKey 长度不能超过 ${DEDUPE_KEY_MAX_LENGTH}`);
          dedupeKey = trimmed;
        } else {
          dedupeKey = trimmed;
        }
      }
    } else {
      dedupeKey = `blueprint:${blueprint.slug}:${randomUUID()}`;
    }

    let description: string | null = null;
    if (dto?.description !== undefined && dto.description !== null) {
      if (typeof dto.description !== "string") {
        errors.push("description 必须是字符串");
      } else {
        const trimmed = dto.description.trim();
        if (trimmed.length > DESCRIPTION_MAX_LENGTH) {
          errors.push(`description 长度不能超过 ${DESCRIPTION_MAX_LENGTH}`);
        } else if (trimmed.length > 0) {
          description = trimmed;
        }
      }
    }

    const normalizedBindings: Record<string, NormalizedRoleBinding> = {};
    const rawBindings = dto?.roleBindings;
    if (!isObject(rawBindings)) {
      errors.push("roleBindings 必须是 JSON 对象");
    } else {
      const validSlotKeys = new Set(blueprint.roleSlots.map((s) => s.slotKey));
      for (const key of Object.keys(rawBindings)) {
        if (FORBIDDEN_KEYS.has(key) || !validSlotKeys.has(key)) {
          errors.push(`roleBindings 包含未知角色槽位 "${key}"`);
        }
      }

      for (const slot of blueprint.roleSlots) {
        if (!hasOwn(rawBindings, slot.slotKey)) {
          errors.push(`缺少必填角色槽位绑定 "${slot.slotKey}"`);
          continue;
        }
        const entry = rawBindings[slot.slotKey];
        if (!isObject(entry)) {
          errors.push(`角色槽位 "${slot.slotKey}" 的绑定值必须是对象`);
          continue;
        }
        const rawEmployeeId =
          typeof entry.employeeId === "string" ? entry.employeeId.trim() : "";
        if (!isUuidShape(rawEmployeeId)) {
          errors.push(
            `角色槽位 "${slot.slotKey}" 的 employeeId 必须是有效的 UUID`,
          );
          continue;
        }

        const binding: NormalizedRoleBinding = { employeeId: rawEmployeeId };
        if (entry.maxAttempts !== undefined && entry.maxAttempts !== null) {
          if (
            typeof entry.maxAttempts !== "number" ||
            !Number.isInteger(entry.maxAttempts) ||
            entry.maxAttempts < MIN_MAX_ATTEMPTS ||
            entry.maxAttempts > MAX_MAX_ATTEMPTS
          ) {
            errors.push(
              `角色槽位 "${slot.slotKey}" 的 maxAttempts 必须是 ${MIN_MAX_ATTEMPTS}..${MAX_MAX_ATTEMPTS} 的整数`,
            );
            continue;
          }
          binding.maxAttempts = entry.maxAttempts;
        }

        normalizedBindings[slot.slotKey] = binding;
      }
    }

    if (errors.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: errors.join("；"),
      });
    }

    return {
      name: rawName,
      dedupeKey,
      ownerEmployeeId: rawOwnerId,
      description,
      roleBindings: normalizedBindings,
    };
  }

  private async lookupEmployeeNames(
    employeeIds: readonly string[],
  ): Promise<Map<string, string>> {
    const nameById = new Map<string, string>();
    if (!this.employeeRepo) return nameById;

    const uniqueIds = Array.from(new Set(employeeIds.filter(isUuidShape)));
    if (uniqueIds.length === 0) return nameById;

    try {
      const rows = await this.employeeRepo.find({
        select: { id: true, name: true },
        where: { id: In(uniqueIds) },
      });
      for (const row of rows) {
        if (row?.id && typeof row.name === "string" && row.name.trim()) {
          nameById.set(row.id, row.name.trim());
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `blueprint employee name lookup skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return nameById;
  }

  private materializeNodes(
    blueprint: OrchestrationBlueprintDefinition,
    roleBindings: Record<string, NormalizedRoleBinding>,
    employeeNames: Map<string, string>,
  ): MaterializedBlueprintNode[] {
    const slotByKey = new Map<string, BlueprintRoleSlot>(
      blueprint.roleSlots.map((slot) => [slot.slotKey, slot]),
    );

    return blueprint.nodes.map((node) => {
      const config: Record<string, unknown> = {
        ...node.config,
        blueprintId: blueprint.id,
        blueprintSlug: blueprint.slug,
      };

      let maxAttempts = node.maxAttempts ?? 1;
      const slotKey = node.roleSlotKey ?? null;
      if (slotKey) {
        const slot = slotByKey.get(slotKey);
        const binding = roleBindings[slotKey];
        if (binding) {
          config.roleSlotKey = slotKey;
          config.employeeId = binding.employeeId;
          const employeeName = employeeNames.get(binding.employeeId);
          if (employeeName) {
            config.employeeName = employeeName;
          }
          if (binding.maxAttempts !== undefined) {
            maxAttempts = binding.maxAttempts;
          }
        }
        if (slot) {
          config.roleDisplayName = slot.displayName;
          config.roleResponsibility = slot.responsibility;
          config.recommendedCognitiveSlot = slot.recommendedCognitiveSlot;
          config.cognitiveSlot = slot.recommendedCognitiveSlot;
          config.requiredCapabilities = [...slot.requiredCapabilities];
        }
      }

      return {
        nodeKey: node.nodeKey,
        nodeType: node.nodeType,
        joinPolicy: node.joinPolicy ?? null,
        config,
        slaMs: node.slaMs ?? null,
        maxAttempts,
      };
    });
  }

  private async persistInTransaction(
    manager: EntityManager,
    params: {
      blueprint: OrchestrationBlueprintDefinition;
      name: string;
      dedupeKey: string;
      ownerEmployeeId: string;
      spec: Record<string, unknown>;
      nodes: readonly MaterializedBlueprintNode[];
      createdBy: number | null;
    },
  ): Promise<PersistedInstantiationOutcome> {
    const existing = await manager.findOne(OrchestrationGraph, {
      where: { dedupeKey: params.dedupeKey },
    });
    if (existing) {
      return this.resolveExistingByDedupe(manager, existing, params.blueprint);
    }

    const graphId = randomUUID();
    await manager.insert(OrchestrationGraph, {
      id: graphId,
      name: params.name,
      version: 1,
      ownerEmployeeId: params.ownerEmployeeId,
      spec: params.spec,
      inputSchema: {},
      status: "active",
      dedupeKey: params.dedupeKey,
      createdBy: params.createdBy,
    });

    const nodeIdByKey = new Map<string, string>();
    const nodeRows: Array<Partial<OrchestrationNode>> = [];
    for (const node of params.nodes) {
      const nodeId = randomUUID();
      nodeIdByKey.set(node.nodeKey, nodeId);
      nodeRows.push({
        id: nodeId,
        graphId,
        nodeKey: node.nodeKey,
        nodeType: node.nodeType,
        joinPolicy: node.joinPolicy,
        config: node.config,
        slaMs: node.slaMs,
        maxAttempts: node.maxAttempts,
      });
    }
    if (nodeRows.length > 0) {
      await manager.insert(OrchestrationNode, nodeRows);
    }

    const edgeRows: Array<Partial<OrchestrationEdge>> = [];
    for (const edge of params.blueprint.edges) {
      const fromNodeId = nodeIdByKey.get(edge.fromNodeKey);
      const toNodeId = nodeIdByKey.get(edge.toNodeKey);
      if (!fromNodeId || !toNodeId) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `蓝图边引用了未定义节点：${edge.fromNodeKey} -> ${edge.toNodeKey}`,
        });
      }
      edgeRows.push({
        id: randomUUID(),
        graphId,
        fromNodeId,
        toNodeId,
        branchKey: edge.branchKey ?? null,
        condition: edge.condition ?? {},
        inputMapping: edge.inputMapping ?? {},
      });
    }
    if (edgeRows.length > 0) {
      await manager.insert(OrchestrationEdge, edgeRows);
    }

    return {
      idempotentReplay: false,
      response: {
        graphId,
        name: params.name,
        nodeCount: nodeRows.length,
        edgeCount: edgeRows.length,
        blueprintSlug: params.blueprint.slug,
      },
    };
  }

  private async resolveExistingByDedupe(
    manager: EntityManager,
    existing: OrchestrationGraph,
    blueprint: OrchestrationBlueprintDefinition,
  ): Promise<PersistedInstantiationOutcome> {
    const existingSlug =
      isObject(existing.spec) && typeof existing.spec.blueprintSlug === "string"
        ? existing.spec.blueprintSlug
        : null;
    if (existingSlug !== blueprint.slug) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `dedupeKey "${existing.dedupeKey}" 已被其他编排图占用`,
      });
    }

    const [nodeCount, edgeCount] = await Promise.all([
      manager.count(OrchestrationNode, { where: { graphId: existing.id } }),
      manager.count(OrchestrationEdge, { where: { graphId: existing.id } }),
    ]);

    return {
      idempotentReplay: true,
      response: {
        graphId: existing.id,
        name: existing.name,
        nodeCount,
        edgeCount,
        blueprintSlug: blueprint.slug,
      },
    };
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `orchestration blueprint audit write failed (action=${payload.action}, resourceId=${payload.resourceId ?? "-"}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
