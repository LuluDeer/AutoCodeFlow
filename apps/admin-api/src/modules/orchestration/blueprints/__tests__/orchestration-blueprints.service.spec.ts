import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { DataSource, EntityManager, Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { COGNITIVE_MODEL_SLOTS } from "../../../ai/cognitive-profiles/cognitive-profiles.types";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import type { Employee } from "../../../employee/entities/employee.entity";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationEdge } from "../../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../../entities/orchestration-graph.entity";
import {
  ORCHESTRATION_NODE_TYPES,
  OrchestrationNode,
} from "../../entities/orchestration-node.entity";
import { validateOrchestrationGraphDraft } from "../../graph-tools/orchestration-graph-validator.util";
import {
  BLUEPRINT_CATEGORIES,
  BUILTIN_ORCHESTRATION_BLUEPRINTS,
  findBuiltinBlueprintBySlug,
  listBuiltinBlueprints,
  type BlueprintCategory,
} from "../blueprints.catalog";
import { OrchestrationBlueprintsController } from "../orchestration-blueprints.controller";
import {
  AUDIT_ACTION_BLUEPRINT_INSTANTIATE,
  OrchestrationBlueprintsService,
} from "../orchestration-blueprints.service";

const OWNER_EMP_ID = "11111111-1111-4111-8111-111111111111";
const EMP_A = "22222222-2222-4222-8222-222222222221";
const EMP_B = "22222222-2222-4222-8222-222222222222";
const EMP_C = "22222222-2222-4222-8222-222222222223";
const EMP_D = "22222222-2222-4222-8222-222222222224";
const EMP_E = "22222222-2222-4222-8222-222222222225";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "ops-admin",
  email: "admin@corp.local",
  role: UserRole.ADMIN,
  isActive: true,
};

interface HarnessOptions {
  failOnEdgeInsert?: boolean;
  failAudit?: boolean;
  employees?: Array<{ id: string; name: string }>;
}

function createHarness(options: HarnessOptions = {}) {
  const graphs = new Map<string, OrchestrationGraph>();
  const nodes = new Map<string, OrchestrationNode>();
  const edges = new Map<string, OrchestrationEdge>();
  const auditLogs: AuditLogPayload[] = [];
  let transactionCount = 0;

  const dataSource = {
    async transaction<T>(
      work: (manager: EntityManager) => Promise<T>,
    ): Promise<T> {
      transactionCount += 1;
      // Snapshot for real rollback semantics on error inside transaction
      const graphsSnap = new Map(graphs);
      const nodesSnap = new Map(nodes);
      const edgesSnap = new Map(edges);

      const manager = {
        async findOne(
          entity: unknown,
          findOpts: { where?: Record<string, unknown> },
        ) {
          if (entity === OrchestrationGraph) {
            const dedupeKey = findOpts?.where?.dedupeKey;
            if (typeof dedupeKey === "string") {
              for (const g of graphs.values()) {
                if (g.dedupeKey === dedupeKey) return g;
              }
            }
            const id = findOpts?.where?.id;
            if (typeof id === "string") {
              return graphs.get(id) ?? null;
            }
          }
          return null;
        },
        async count(
          entity: unknown,
          countOpts: { where?: Record<string, unknown> },
        ) {
          const graphId = countOpts?.where?.graphId;
          if (entity === OrchestrationNode) {
            return Array.from(nodes.values()).filter(
              (n) => n.graphId === graphId,
            ).length;
          }
          if (entity === OrchestrationEdge) {
            return Array.from(edges.values()).filter(
              (e) => e.graphId === graphId,
            ).length;
          }
          return 0;
        },
        async insert(
          entity: unknown,
          payload: Record<string, unknown> | Array<Record<string, unknown>>,
        ) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const now = new Date();

          if (entity === OrchestrationGraph) {
            for (const row of rows) {
              for (const existing of graphs.values()) {
                if (existing.dedupeKey === row.dedupeKey) {
                  const err = Object.assign(
                    new Error(
                      "duplicate key value violates uq_orch_graph_dedupe",
                    ),
                    { code: "23505" },
                  );
                  throw err;
                }
              }
              const graph = {
                ...(row as unknown as OrchestrationGraph),
                createdAt: now,
                updatedAt: now,
              };
              graphs.set(graph.id, graph);
            }
            return { identifiers: rows.map((r) => ({ id: r.id })) };
          }

          if (entity === OrchestrationNode) {
            for (const row of rows) {
              const node = {
                ...(row as unknown as OrchestrationNode),
                createdAt: now,
              };
              nodes.set(node.id, node);
            }
            return { identifiers: rows.map((r) => ({ id: r.id })) };
          }

          if (entity === OrchestrationEdge) {
            if (options.failOnEdgeInsert) {
              throw new Error("simulated edge insert failure");
            }
            for (const row of rows) {
              const edge = {
                ...(row as unknown as OrchestrationEdge),
                createdAt: now,
              };
              edges.set(edge.id, edge);
            }
            return { identifiers: rows.map((r) => ({ id: r.id })) };
          }

          throw new Error(`Unexpected entity insert: ${String(entity)}`);
        },
      } as unknown as EntityManager;

      try {
        return await work(manager);
      } catch (err) {
        graphs.clear();
        for (const [k, v] of graphsSnap) graphs.set(k, v);
        nodes.clear();
        for (const [k, v] of nodesSnap) nodes.set(k, v);
        edges.clear();
        for (const [k, v] of edgesSnap) edges.set(k, v);
        throw err;
      }
    },
  } as unknown as DataSource;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (options.failAudit) {
        throw new Error("audit sink temporarily unavailable");
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const employeeRows = options.employees ?? [
    { id: OWNER_EMP_ID, name: "值班主责官" },
    { id: EMP_A, name: "日志采集员-Alpha" },
    { id: EMP_B, name: "根因专家-Beta" },
    { id: EMP_C, name: "变更侦探-Gamma" },
    { id: EMP_D, name: "风险核验官-Delta" },
    { id: EMP_E, name: "止损执行员-Epsilon" },
  ];

  const employeeRepo = {
    find: jest.fn(async () => employeeRows),
  } as unknown as Repository<Employee>;

  const service = new OrchestrationBlueprintsService(
    dataSource,
    audit,
    employeeRepo,
  );

  return {
    service,
    graphs,
    nodes,
    edges,
    auditLogs,
    audit,
    employeeRepo,
    getTransactionCount: () => transactionCount,
  };
}

function makeBindingsForBlueprint(
  slug: string,
): Record<string, { employeeId: string; maxAttempts?: number }> {
  const bp = findBuiltinBlueprintBySlug(slug);
  if (!bp) throw new Error(`Missing blueprint ${slug}`);
  const pool = [EMP_A, EMP_B, EMP_C, EMP_D, EMP_E];
  const out: Record<string, { employeeId: string; maxAttempts?: number }> = {};
  bp.roleSlots.forEach((slot, idx) => {
    out[slot.slotKey] = {
      employeeId: pool[idx % pool.length],
    };
  });
  return out;
}

function cleanPath(handler: object): string {
  return String(Reflect.getMetadata(PATH_METADATA, handler) ?? "").replace(
    /^\/+/,
    "",
  );
}

describe("OrchestrationBlueprints Catalog Integrity", () => {
  it("contains all 4 built-in enterprise blueprints with unique ids/slugs and valid categories", () => {
    expect(BUILTIN_ORCHESTRATION_BLUEPRINTS).toHaveLength(4);
    const slugs = BUILTIN_ORCHESTRATION_BLUEPRINTS.map((b) => b.slug);
    expect(slugs).toEqual([
      "incident-triage-squad",
      "release-verification-crew",
      "sop-change-review-trio",
      "pii-safe-data-briefing",
    ]);

    const ids = new Set(BUILTIN_ORCHESTRATION_BLUEPRINTS.map((b) => b.id));
    expect(ids.size).toBe(4);

    const categories = BUILTIN_ORCHESTRATION_BLUEPRINTS.map((b) => b.category);
    expect(categories).toEqual([
      "incident_ops",
      "release_qa",
      "compliance_review",
      "data_pipeline",
    ]);
    for (const category of categories) {
      expect(BLUEPRINT_CATEGORIES).toContain(category);
    }
  });

  it("validates every built-in blueprint cleanly through validateOrchestrationGraphDraft (0 errors, 0 warnings)", () => {
    const validCognitiveSlots = new Set<string>(COGNITIVE_MODEL_SLOTS);
    const validNodeTypes = new Set<string>(ORCHESTRATION_NODE_TYPES);

    for (const bp of BUILTIN_ORCHESTRATION_BLUEPRINTS) {
      expect(bp.roleSlots.length).toBeGreaterThanOrEqual(2);
      const slotKeys = new Set(bp.roleSlots.map((s) => s.slotKey));
      expect(slotKeys.size).toBe(bp.roleSlots.length);

      for (const slot of bp.roleSlots) {
        expect(validCognitiveSlots.has(slot.recommendedCognitiveSlot)).toBe(
          true,
        );
        expect(validNodeTypes.has(slot.defaultNodeType)).toBe(true);
        expect(slot.requiredCapabilities.length).toBeGreaterThan(0);
      }

      const referencedSlots = new Set<string>();
      for (const node of bp.nodes) {
        expect(validNodeTypes.has(node.nodeType)).toBe(true);
        if (node.roleSlotKey) {
          expect(slotKeys.has(node.roleSlotKey)).toBe(true);
          referencedSlots.add(node.roleSlotKey);
        }
      }
      // Every declared roleSlot is wired to at least one node
      for (const key of slotKeys) {
        expect(referencedSlots.has(key)).toBe(true);
      }

      // Every blueprint has at least one on_failure replan edge
      const onFailureEdges = bp.edges.filter(
        (e) => e.condition?.triggerOn === "failed",
      );
      expect(onFailureEdges.length).toBeGreaterThan(0);

      const result = validateOrchestrationGraphDraft({
        name: bp.name,
        spec: { replanPolicy: bp.replanPolicy },
        nodes: bp.nodes.map((n) => ({
          nodeKey: n.nodeKey,
          nodeType: n.nodeType,
          ...(n.joinPolicy ? { joinPolicy: n.joinPolicy } : {}),
          config: n.config,
          ...(n.slaMs ? { slaMs: n.slaMs } : {}),
          maxAttempts: n.maxAttempts ?? 1,
        })),
        edges: bp.edges.map((e) => ({
          fromNodeKey: e.fromNodeKey,
          toNodeKey: e.toNodeKey,
          ...(e.branchKey ? { branchKey: e.branchKey } : {}),
          condition: e.condition ?? {},
          ...(e.inputMapping ? { inputMapping: e.inputMapping } : {}),
        })),
      });

      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.summary.hasCycle).toBe(false);
      expect(result.summary.rootNodeKeys).toHaveLength(1);
    }
  });

  it("encodes exact crew topology semantics for all 4 blueprints", () => {
    const incident = findBuiltinBlueprintBySlug("incident-triage-squad");
    expect(incident).not.toBeNull();
    const incidentMerge = incident!.nodes.find(
      (n) => n.nodeType === "merge_decision",
    );
    expect(incidentMerge?.config.mergeMode).toBe("synthesize_consensus");
    expect(incidentMerge?.joinPolicy).toBe("all");
    expect(incident!.nodes.some((n) => n.nodeType === "human_approval")).toBe(
      true,
    );
    expect(incident!.nodes.some((n) => n.nodeType === "sop")).toBe(true);

    const release = findBuiltinBlueprintBySlug("release-verification-crew");
    expect(release).not.toBeNull();
    expect(release!.nodes[0].nodeType).toBe("script");
    expect(release!.nodes.some((n) => n.nodeType === "sop")).toBe(true);
    expect(release!.nodes.some((n) => n.nodeType === "human_approval")).toBe(
      true,
    );

    const sopReview = findBuiltinBlueprintBySlug("sop-change-review-trio");
    expect(sopReview).not.toBeNull();
    const adversarialMerge = sopReview!.nodes.find(
      (n) => n.nodeType === "merge_decision",
    );
    expect(adversarialMerge?.config.mergeMode).toBe("adversarial_review");
    expect(adversarialMerge?.joinPolicy).toBe("all");
    expect(sopReview!.nodes.some((n) => n.nodeType === "human_approval")).toBe(
      true,
    );

    const pii = findBuiltinBlueprintBySlug("pii-safe-data-briefing");
    expect(pii).not.toBeNull();
    const analystSlot = pii!.roleSlots.find(
      (s) => s.slotKey === "data_analyst",
    );
    const verifierSlot = pii!.roleSlots.find(
      (s) => s.slotKey === "briefing_verifier",
    );
    expect(analystSlot?.recommendedCognitiveSlot).toBe("reasoning_coding");
    expect(verifierSlot?.recommendedCognitiveSlot).toBe("verifier");
  });

  it("returns defensive clones so external mutations cannot corrupt the catalog", () => {
    const first = listBuiltinBlueprints("incident_ops");
    first[0].name = "MUTATED";
    (first[0].roleSlots[0].requiredCapabilities as string[]).push("tampered");

    const second = findBuiltinBlueprintBySlug("incident-triage-squad");
    expect(second?.name).not.toBe("MUTATED");
    expect(second?.roleSlots[0].requiredCapabilities).not.toContain("tampered");
  });
});

describe("OrchestrationBlueprintsService", () => {
  it("lists all blueprints and filters cleanly by category", () => {
    const { service } = createHarness();

    const all = service.listBlueprints();
    expect(all.total).toBe(4);
    expect(all.items).toHaveLength(4);

    const perCategory: BlueprintCategory[] = [
      "incident_ops",
      "release_qa",
      "compliance_review",
      "data_pipeline",
    ];
    for (const category of perCategory) {
      const filtered = service.listBlueprints({ category });
      expect(filtered.total).toBe(1);
      expect(filtered.items[0].category).toBe(category);
    }
  });

  it("rejects invalid category filter with 400 VALIDATION_FAILED", () => {
    const { service } = createHarness();
    let caught: unknown;
    try {
      service.listBlueprints({ category: "oa_leave" as BlueprintCategory });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(BadRequestException);
    expect((caught as AppError).errorCode).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it("returns blueprint detail by slug and throws 404 for unknown slug", () => {
    const { service } = createHarness();
    const detail = service.getBlueprintBySlug("incident-triage-squad");
    expect(detail.slug).toBe("incident-triage-squad");
    expect(detail.roleSlots.length).toBe(5);

    expect(() => service.getBlueprintBySlug("does-not-exist")).toThrow(
      NotFoundException,
    );
  });

  it("rejects missing required roleSlot with 400 and performs zero DB/audit writes", async () => {
    const { service, graphs, nodes, edges, auditLogs, getTransactionCount } =
      createHarness();
    const bindings = makeBindingsForBlueprint("incident-triage-squad");
    delete bindings.risk_verifier;

    await expect(
      service.instantiateBlueprint(
        "incident-triage-squad",
        {
          name: "核心支付排障编队",
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: bindings,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(getTransactionCount()).toBe(0);
    expect(graphs.size).toBe(0);
    expect(nodes.size).toBe(0);
    expect(edges.size).toBe(0);
    expect(auditLogs).toHaveLength(0);
  });

  it("rejects invalid employeeId UUID, invalid maxAttempts, unknown slotKey, and unknown slug", async () => {
    const { service, getTransactionCount } = createHarness();

    await expect(
      service.instantiateBlueprint(
        "unknown-crew",
        {
          name: "bad",
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: {},
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(NotFoundException);

    const badUuidBindings = makeBindingsForBlueprint("sop-change-review-trio");
    badUuidBindings.policy_auditor = { employeeId: "not-a-uuid" };
    await expect(
      service.instantiateBlueprint(
        "sop-change-review-trio",
        {
          name: "SOP 双审",
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: badUuidBindings,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    const badAttemptsBindings = makeBindingsForBlueprint(
      "sop-change-review-trio",
    );
    badAttemptsBindings.policy_auditor.maxAttempts = 9;
    await expect(
      service.instantiateBlueprint(
        "sop-change-review-trio",
        {
          name: "SOP 双审",
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: badAttemptsBindings,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    const extraSlotBindings = makeBindingsForBlueprint(
      "sop-change-review-trio",
    );
    extraSlotBindings.mystery_slot = { employeeId: EMP_C };
    await expect(
      service.instantiateBlueprint(
        "sop-change-review-trio",
        {
          name: "SOP 双审",
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: extraSlotBindings,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(getTransactionCount()).toBe(0);
  });

  it("atomically instantiates graph + nodes + edges, enriches node configs, and writes audit log", async () => {
    const { service, graphs, nodes, edges, auditLogs, getTransactionCount } =
      createHarness();
    const bindings = makeBindingsForBlueprint("incident-triage-squad");
    bindings.root_cause_analyst.maxAttempts = 4;

    const result = await service.instantiateBlueprint(
      "incident-triage-squad",
      {
        name: "订单中心 P0 故障排障编队",
        dedupeKey: "incident-triage:order-center:v1",
        ownerEmployeeId: OWNER_EMP_ID,
        roleBindings: bindings,
        description: "生产订单核心链路 5xx 联合排障",
      },
      ADMIN_USER,
    );

    const blueprint = findBuiltinBlueprintBySlug("incident-triage-squad")!;
    expect(result).toEqual({
      graphId: expect.any(String),
      name: "订单中心 P0 故障排障编队",
      nodeCount: blueprint.nodes.length,
      edgeCount: blueprint.edges.length,
      blueprintSlug: "incident-triage-squad",
    });
    expect(getTransactionCount()).toBe(1);
    expect(graphs.size).toBe(1);
    expect(nodes.size).toBe(blueprint.nodes.length);
    expect(edges.size).toBe(blueprint.edges.length);

    const savedGraph = graphs.get(result.graphId)!;
    expect(savedGraph.version).toBe(1);
    expect(savedGraph.status).toBe("active");
    expect(savedGraph.ownerEmployeeId).toBe(OWNER_EMP_ID);
    expect(savedGraph.dedupeKey).toBe("incident-triage:order-center:v1");
    expect(savedGraph.createdBy).toBe(ADMIN_USER.id);
    expect(savedGraph.spec).toMatchObject({
      source: "crew_blueprint",
      blueprintId: blueprint.id,
      blueprintSlug: "incident-triage-squad",
      blueprintCategory: "incident_ops",
      replanPolicy: { maxReplans: 2, escalateOnExhausted: true },
      description: "生产订单核心链路 5xx 联合排障",
    });

    const nodeByKey = new Map(
      Array.from(nodes.values()).map((n) => [n.nodeKey, n]),
    );
    const rcaNode = nodeByKey.get("root_cause_analyst")!;
    expect(rcaNode.graphId).toBe(result.graphId);
    expect(rcaNode.maxAttempts).toBe(4);
    expect(rcaNode.config).toMatchObject({
      employeeId: EMP_B,
      employeeName: "根因专家-Beta",
      roleSlotKey: "root_cause_analyst",
      recommendedCognitiveSlot: "reasoning_coding",
      cognitiveSlot: "reasoning_coding",
      blueprintSlug: "incident-triage-squad",
    });

    const mergeNode = nodeByKey.get("consensus_merge")!;
    expect(mergeNode.nodeType).toBe("merge_decision");
    expect(mergeNode.joinPolicy).toBe("all");
    expect(mergeNode.config.mergeMode).toBe("synthesize_consensus");

    // Every persisted edge resolves cleanly to minted node UUIDs in this graph
    const persistedNodeIds = new Set(Array.from(nodes.keys()));
    for (const edge of edges.values()) {
      expect(edge.graphId).toBe(result.graphId);
      expect(persistedNodeIds.has(edge.fromNodeId)).toBe(true);
      expect(persistedNodeIds.has(edge.toNodeId)).toBe(true);
      expect(edge.fromNodeId).not.toBe(edge.toNodeId);
    }

    const onFailureEdges = Array.from(edges.values()).filter(
      (e) => e.condition?.triggerOn === "failed",
    );
    expect(onFailureEdges.length).toBeGreaterThanOrEqual(2);

    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      action: AUDIT_ACTION_BLUEPRINT_INSTANTIATE,
      resource: "orchestration_graph",
      resourceId: result.graphId,
      result: "success",
      detail: expect.objectContaining({
        blueprintSlug: "incident-triage-squad",
        graphId: result.graphId,
        nodeCount: blueprint.nodes.length,
        edgeCount: blueprint.edges.length,
        idempotentReplay: false,
      }),
    });
  });

  it("rolls back entire transaction when edge persistence fails (zero orphan rows, zero audit logs)", async () => {
    const { service, graphs, nodes, edges, auditLogs } = createHarness({
      failOnEdgeInsert: true,
    });
    const bindings = makeBindingsForBlueprint("pii-safe-data-briefing");

    await expect(
      service.instantiateBlueprint(
        "pii-safe-data-briefing",
        {
          name: "月度经营脱敏简报",
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: bindings,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow("simulated edge insert failure");

    expect(graphs.size).toBe(0);
    expect(nodes.size).toBe(0);
    expect(edges.size).toBe(0);
    expect(auditLogs).toHaveLength(0);
  });

  it("handles idempotent dedupeKey replay for same blueprint and rejects cross-blueprint dedupeKey conflict with 409", async () => {
    const { service, graphs, auditLogs } = createHarness();
    const dedupeKey = "shared-dedupe-key-001";

    const first = await service.instantiateBlueprint(
      "release-verification-crew",
      {
        name: "核心服务发布核验",
        dedupeKey,
        ownerEmployeeId: OWNER_EMP_ID,
        roleBindings: makeBindingsForBlueprint("release-verification-crew"),
      },
      ADMIN_USER,
    );

    const replay = await service.instantiateBlueprint(
      "release-verification-crew",
      {
        name: "核心服务发布核验",
        dedupeKey,
        ownerEmployeeId: OWNER_EMP_ID,
        roleBindings: makeBindingsForBlueprint("release-verification-crew"),
      },
      ADMIN_USER,
    );

    expect(replay).toEqual(first);
    expect(graphs.size).toBe(1);
    expect(auditLogs[1].detail?.idempotentReplay).toBe(true);

    await expect(
      service.instantiateBlueprint(
        "pii-safe-data-briefing",
        {
          name: "冲突蓝图",
          dedupeKey,
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: makeBindingsForBlueprint("pii-safe-data-briefing"),
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it("instantiates all 4 built-in blueprints cleanly and remains fail-open if audit sink throws", async () => {
    const { service, graphs } = createHarness({ failAudit: true });

    for (const bp of BUILTIN_ORCHESTRATION_BLUEPRINTS) {
      const res = await service.instantiateBlueprint(
        bp.slug,
        {
          name: `${bp.name}（测试实例）`,
          ownerEmployeeId: OWNER_EMP_ID,
          roleBindings: makeBindingsForBlueprint(bp.slug),
        },
        ADMIN_USER,
      );
      expect(res.blueprintSlug).toBe(bp.slug);
      expect(res.nodeCount).toBe(bp.nodes.length);
      expect(res.edgeCount).toBe(bp.edges.length);
    }
    expect(graphs.size).toBe(4);
  });
});

describe("OrchestrationBlueprintsController Route Authz & Delegation", () => {
  it("enforces JwtAuthGuard, strict method-level @Roles, NO @WriteGuard, NO @Public, and static route before :slug", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, OrchestrationBlueprintsController),
    ).toBe("orchestration-blueprints");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, OrchestrationBlueprintsController),
    ).toEqual(expect.arrayContaining([JwtAuthGuard]));
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, OrchestrationBlueprintsController),
    ).toBeUndefined();

    // Verify property declaration order puts collection route before parameterized :slug routes
    const methodNames = Object.getOwnPropertyNames(
      OrchestrationBlueprintsController.prototype,
    ).filter((name) => name !== "constructor");
    expect(methodNames.indexOf("list")).toBeLessThan(
      methodNames.indexOf("getBySlug"),
    );
    expect(methodNames.indexOf("list")).toBeLessThan(
      methodNames.indexOf("instantiate"),
    );

    const cases: Array<
      [
        keyof OrchestrationBlueprintsController,
        RequestMethod,
        string,
        UserRole[],
      ]
    > = [
      ["list", RequestMethod.GET, "", [UserRole.ADMIN, UserRole.USER]],
      [
        "getBySlug",
        RequestMethod.GET,
        ":slug",
        [UserRole.ADMIN, UserRole.USER],
      ],
      [
        "instantiate",
        RequestMethod.POST,
        ":slug/instantiate",
        [UserRole.ADMIN],
      ],
    ];

    for (const [name, method, path, expectedRoles] of cases) {
      const handler = OrchestrationBlueprintsController.prototype[
        name
      ] as object;
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
      expect(cleanPath(handler)).toBe(path);
      expect(Reflect.getOwnMetadata(ROLES_KEY, handler)).toEqual(expectedRoles);
      expect(Reflect.getOwnMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
      expect(Reflect.getOwnMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    }
  });

  it("delegates list, getBySlug, and instantiate cleanly to service", async () => {
    const { service } = createHarness();
    const controller = new OrchestrationBlueprintsController(service);

    const listed = controller.list({ category: "release_qa" });
    expect(listed.total).toBe(1);
    expect(listed.items[0].slug).toBe("release-verification-crew");

    const detail = controller.getBySlug("sop-change-review-trio");
    expect(detail.slug).toBe("sop-change-review-trio");

    const created = await controller.instantiate(
      "sop-change-review-trio",
      {
        name: "核心支付 SOP 变更双审",
        ownerEmployeeId: OWNER_EMP_ID,
        roleBindings: makeBindingsForBlueprint("sop-change-review-trio"),
      },
      ADMIN_USER,
    );
    expect(created.blueprintSlug).toBe("sop-change-review-trio");
    expect(created.nodeCount).toBe(5);
    expect(created.edgeCount).toBe(7);
  });
});
