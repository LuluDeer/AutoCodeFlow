import type { DataSource, EntityManager, Repository } from "typeorm";

const METHOD_METADATA = "method";
const PATH_METADATA = "path";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddEmployeeEvolutionProposals1790000000419 } from "../../../migrations/1790000000419-AddEmployeeEvolutionProposals";
import type { AuditService } from "../../audit/audit.service";
import type { EmployeeVersion } from "../../employee/entities/employee-version.entity";
import type { EmployeeVersionService } from "../../employee/employee-version.service";
import type { SopService } from "../../sop/sop.service";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeEvolutionController } from "../employee-evolution.controller";
import {
  buildStagedEmployeeVersionDto,
  DEFAULT_CONSTRAINT_SECTION_HEADING,
  DEFAULT_LESSON_SECTION_HEADING,
  mergeMarkdownSection,
  planEvolutionProposalsFromEvidence,
} from "../employee-evolution-reflection.util";
import { EmployeeEvolutionService } from "../employee-evolution.service";
import {
  EmployeeEvolutionProposal,
  type EvolutionProposalStatus,
} from "../entities/employee-evolution-proposal.entity";
import { EmployeeReflectionState } from "../entities/employee-reflection-state.entity";

const EMP_ID = "11111111-1111-4111-8111-111111111111";
const PROPOSAL_ID = "22222222-2222-4222-8222-222222222222";
const DRAFT_VERSION_ID = "33333333-3333-4333-8333-333333333333";
const PUBLISHED_VERSION_ID = "44444444-4444-4444-8444-444444444444";
const SOP_DRAFT_ID = "55555555-5555-4555-8555-555555555555";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeProposalRow(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  const now = new Date("2026-12-26T10:00:00.000Z").toISOString();
  return {
    id: PROPOSAL_ID,
    employee_id: EMP_ID,
    status: "draft",
    proposal_type: "append_lesson",
    title: "改进事实准确性教训",
    rationale: "近期出现 3 次事实错误负向反馈",
    patch_json: {
      sectionHeading: DEFAULT_LESSON_SECTION_HEADING,
      targetField: "personaPrompt",
      lessonMarkdown: "- [事实准确性] 输出数值前先核对工具返回结果。",
      clusterKey: "lesson:feedback:incorrect",
      changelogSummary: "追加事实核对教训",
    },
    evidence_json: [
      {
        kind: "negative_feedback",
        id: "fb-1",
        summary: "[incorrect] 金额汇总少算了一项",
        occurredAt: now,
      },
    ],
    source: "reflection",
    staged_asset_id: null,
    resolved_by_user_id: null,
    resolved_at: null,
    resolution_note: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

describe("AddEmployeeEvolutionProposals1790000000419 migration", () => {
  it("up() creates both tables & 4 indexes and down() symmetrically drops all indexes before tables", async () => {
    const migration = new AddEmployeeEvolutionProposals1790000000419();
    expect(migration.name).toBe("AddEmployeeEvolutionProposals1790000000419");

    const upSqls: string[] = [];
    const downSqls: string[] = [];

    await migration.up({
      query: async (sql: string) => {
        upSqls.push(sql);
      },
    } as never);

    await migration.down({
      query: async (sql: string) => {
        downSqls.push(sql);
      },
    } as never);

    const createdIndexes = upSqls
      .map((s) => s.match(/CREATE INDEX IF NOT EXISTS "([^"]+)"/)?.[1])
      .filter((x): x is string => Boolean(x));
    const droppedIndexes = downSqls
      .map((s) => s.match(/DROP INDEX IF EXISTS "([^"]+)"/)?.[1])
      .filter((x): x is string => Boolean(x));

    expect(createdIndexes).toHaveLength(4);
    expect(droppedIndexes.sort()).toEqual([...createdIndexes].sort());
    expect(
      upSqls.some((s) => s.includes('"employee_evolution_proposals"')),
    ).toBe(true);
    expect(upSqls.some((s) => s.includes('"employee_reflection_states"'))).toBe(
      true,
    );
    expect(
      downSqls.some((s) =>
        s.includes('DROP TABLE IF EXISTS "employee_evolution_proposals"'),
      ),
    ).toBe(true);
    expect(
      downSqls.some((s) =>
        s.includes('DROP TABLE IF EXISTS "employee_reflection_states"'),
      ),
    ).toBe(true);
  });
});

describe("EmployeeEvolutionController metadata & route order", () => {
  it("protects all routes with @Roles(ADMIN), no @WriteGuard, and places static routes before :proposalId", () => {
    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      EmployeeEvolutionController,
    );
    expect(classRoles).toEqual([UserRole.ADMIN]);

    const proto = EmployeeEvolutionController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );

    const routePaths: string[] = [];
    for (const name of methodNames) {
      const handler = (proto as unknown as Record<string, unknown>)[name];
      if (typeof handler !== "function") continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler);
      if (method === undefined) continue;
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as string;
      routePaths.push(routePath);
    }

    const reflectIdx = routePaths.indexOf("reflect");
    const salienceIdx = routePaths.indexOf("salience");
    const firstParamIdx = routePaths.findIndex((p) =>
      p.includes(":proposalId"),
    );

    expect(reflectIdx).toBeGreaterThanOrEqual(0);
    expect(salienceIdx).toBeGreaterThanOrEqual(0);
    expect(firstParamIdx).toBeGreaterThan(reflectIdx);
    expect(firstParamIdx).toBeGreaterThan(salienceIdx);
  });
});

describe("planEvolutionProposalsFromEvidence & patch application", () => {
  it("clusters rejections, negative feedback, runtime failures, and proven memories into concrete redacted proposals", () => {
    const now = new Date("2026-12-26T10:00:00.000Z");
    const { proposals, scannedEvidenceCount } =
      planEvolutionProposalsFromEvidence({
        employeeId: EMP_ID,
        employeeName: "账单核对专员",
        triggerFailures: [
          {
            id: "run-1",
            errorSummary:
              "Upstream 504 timeout Bearer sk-live-supersecret1234567890abcdef",
            skipReason: null,
            summaryText: null,
            createdAt: now,
          },
          {
            id: "run-2",
            errorSummary: "Upstream 504 timeout on order 998123",
            skipReason: null,
            summaryText: null,
            createdAt: now,
          },
        ],
        workItemFailures: [],
        auditRejections: [
          {
            id: "901",
            capabilityId: "billing.refund",
            decision: "deny",
            reasonCode: "AMOUNT_EXCEEDS_LIMIT",
            resultStatus: "rejected",
            createdAt: now,
          },
          {
            id: "902",
            capabilityId: "billing.refund",
            decision: "ask",
            reasonCode: "HUMAN_REJECTED",
            resultStatus: "rejected",
            createdAt: now,
          },
        ],
        negativeFeedbacks: [
          {
            id: "fb-1",
            reasonTags: ["incorrect"],
            comment: "对账金额与凭证不一致",
            createdAt: now,
          },
        ],
        memories: [
          {
            id: "mem-1",
            scope: "role",
            kind: "experience",
            outcome: "succeeded",
            content: "月底对账前先拉取结算批次并核验币种汇率",
            tags: "reconcile,finance",
            importance: 0.85,
            accessCount: 5,
            updatedAt: now,
          },
          {
            id: "mem-2",
            scope: "team",
            kind: "experience",
            outcome: "succeeded",
            content: "对账差异超过阈值时输出差异明细表并通知财务复核",
            tags: "reconcile",
            importance: 0.8,
            accessCount: 4,
            updatedAt: now,
          },
        ],
      });

    expect(scannedEvidenceCount).toBe(7);
    const types = proposals.map((p) => p.proposalType);
    expect(types).toContain("refine_constraint");
    expect(types).toContain("append_lesson");
    expect(types).toContain("graduate_to_sop");

    // Secret redaction check
    const serialized = JSON.stringify(proposals);
    expect(serialized).not.toContain("sk-live-supersecret1234567890abcdef");

    const constraintProposal = proposals.find(
      (p) => p.proposalType === "refine_constraint",
    )!;
    expect(constraintProposal.evidenceJson).toHaveLength(2);
    expect(constraintProposal.patchJson.capabilityKeys).toEqual([
      "billing.refund",
    ]);

    const sopProposal = proposals.find(
      (p) => p.proposalType === "graduate_to_sop",
    )!;
    expect(sopProposal.patchJson.slug).toMatch(/^[a-z0-9][a-z0-9-]{0,127}$/);
    expect(sopProposal.patchJson.frontMatterYaml).toContain("acceptance: []");
  });

  it("stages draft EmployeeVersion DTO preserving existing capabilities/policies and deduplicating section edits", () => {
    const baseVersion = {
      id: PUBLISHED_VERSION_ID,
      employeeId: EMP_ID,
      version: 3,
      personaPrompt: "你是账单核对专员。",
      capabilitySet: ["billing.read", "billing.refund"],
      memoryPolicy: { retentionDays: 30 },
      triggerConfig: [
        { kind: "cron" as const, expression: "0 9 * * *", timezone: "UTC" },
      ],
      approvalPolicy: { requireExplicitConfirmation: ["billing.wire"] },
      changelog: "v3",
      status: "published" as const,
    } as unknown as EmployeeVersion;

    const draftDto = buildStagedEmployeeVersionDto(baseVersion, {
      id: PROPOSAL_ID,
      proposalType: "refine_constraint",
      title: "收敛退款能力边界",
      patchJson: {
        sectionHeading: DEFAULT_CONSTRAINT_SECTION_HEADING,
        constraintRule: "- 调用 billing.refund 前必须核对审批单号。",
        approvalPolicyPatch: {
          requireExplicitConfirmation: ["billing.refund", "billing.wire"],
          strictRefundGuard: true,
        },
      },
    });

    expect(draftDto.capabilitySet).toEqual(["billing.read", "billing.refund"]);
    expect(draftDto.memoryPolicy).toEqual({ retentionDays: 30 });
    expect(draftDto.triggerConfig).toHaveLength(1);
    expect(draftDto.personaPrompt).toContain(
      DEFAULT_CONSTRAINT_SECTION_HEADING,
    );
    expect(draftDto.personaPrompt).toContain(
      "- 调用 billing.refund 前必须核对审批单号。",
    );
    expect(draftDto.approvalPolicy).toEqual({
      requireExplicitConfirmation: ["billing.wire", "billing.refund"],
      strictRefundGuard: true,
    });

    // Idempotent section merge
    const mergedTwice = mergeMarkdownSection(
      draftDto.personaPrompt,
      DEFAULT_CONSTRAINT_SECTION_HEADING,
      "- 调用 billing.refund 前必须核对审批单号。",
    );
    expect(mergedTwice).toBe(draftDto.personaPrompt);
  });
});

describe("EmployeeEvolutionService", () => {
  function createHarness(opts?: {
    employeeStatus?: string;
    proposalRow?: Record<string, unknown> | null;
    reflectionState?: EmployeeReflectionState | null;
    existingSopSlugs?: string[];
    pgTupleReturning?: boolean;
    failProposalUpdate?: boolean;
  }) {
    const auditLogs: unknown[] = [];
    const createdDrafts: unknown[] = [];
    const sopDraftCalls: unknown[] = [];
    const committedVersionDrafts: Array<Record<string, unknown>> = [];
    const committedSopDrafts: Array<Record<string, unknown>> = [];
    let txVersionDrafts: Array<Record<string, unknown>> = [];
    let txSopDrafts: Array<Record<string, unknown>> = [];
    let currentSalience = {
      employee_id: EMP_ID,
      salience_score: 0,
      failure_count: 0,
      rejection_count: 0,
      negative_feedback_count: 0,
      last_reflected_at: null as string | null,
      cooldown_until: null as string | null,
      updated_at: new Date().toISOString(),
    };
    let storedProposal: Record<string, unknown> | null =
      opts?.proposalRow === undefined ? makeProposalRow() : opts.proposalRow;

    const proposalRepo = {
      findOne: jest.fn(async () => null),
      create: jest.fn((data: unknown) => ({
        id: PROPOSAL_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...(data as object),
      })),
      save: jest.fn(async (entity: unknown) => entity),
      find: jest.fn(async () => []),
      update: jest.fn(async () => ({ affected: 1 })),
    } as unknown as Repository<EmployeeEvolutionProposal>;

    const stateRepo = {
      findOne: jest.fn(async () => opts?.reflectionState ?? null),
    } as unknown as Repository<EmployeeReflectionState>;

    const em = {
      getRepository: jest.fn(() => proposalRepo),
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes("FOR UPDATE")) {
          return storedProposal ? [{ ...storedProposal }] : [];
        }
        if (
          sql.includes('MAX("version")') &&
          sql.includes('FROM "employee_version"')
        ) {
          return [{ maxVersion: 2 }];
        }
        if (sql.includes('INSERT INTO "employee_version"')) {
          const row = {
            id: DRAFT_VERSION_ID,
            employee_id: params[0],
            version: params[1],
            persona_prompt: params[2],
            capability_set: JSON.parse(String(params[3])),
            changelog: params[7],
            status: "draft",
            created_by: params[8],
          };
          txVersionDrafts.push(row);
          return opts?.pgTupleReturning
            ? [[{ id: DRAFT_VERSION_ID, version: Number(params[1]) }], 1]
            : [{ id: DRAFT_VERSION_ID, version: Number(params[1]) }];
        }
        if (sql.includes('INSERT INTO "sops"')) {
          const row = {
            id: SOP_DRAFT_ID,
            slug: String(params[0]),
            title: String(params[1]),
            frontMatterJson: JSON.parse(String(params[2])),
            bodyMarkdown: String(params[3]),
            createdBy: String(params[4]),
            convertKey: String(params[5]),
            status: "draft",
          };
          txSopDrafts.push(row);
          return opts?.pgTupleReturning
            ? [
                [
                  {
                    id: row.id,
                    slug: row.slug,
                    title: row.title,
                    status: row.status,
                  },
                ],
                1,
              ]
            : [
                {
                  id: row.id,
                  slug: row.slug,
                  title: row.title,
                  status: row.status,
                },
              ];
        }
        if (sql.includes('FROM "employee_version"')) {
          return [
            {
              id: PUBLISHED_VERSION_ID,
              employeeId: EMP_ID,
              version: 2,
              personaPrompt: "基础岗位说明",
              capabilitySet: ["billing.read"],
              memoryPolicy: {},
              triggerConfig: [],
              approvalPolicy: {},
              changelog: "v2",
              status: "published",
            },
          ];
        }
        if (sql.includes('FROM "sops" WHERE "slug"')) {
          const slug = String(params[0]);
          return (opts?.existingSopSlugs ?? []).includes(slug)
            ? [{ "?column?": 1 }]
            : [];
        }
        if (
          sql.includes('UPDATE "employee_evolution_proposals"') &&
          sql.includes("'approved'")
        ) {
          if (
            opts?.failProposalUpdate ||
            !storedProposal ||
            storedProposal.status !== "draft"
          ) {
            return opts?.pgTupleReturning ? [[], 0] : [];
          }
          storedProposal = {
            ...storedProposal,
            status: "approved",
            staged_asset_id: params[0],
            resolved_by_user_id: params[1],
            resolved_at: (params[2] as Date).toISOString(),
            resolution_note: params[3],
            patch_json: JSON.parse(String(params[4])),
            updated_at: (params[2] as Date).toISOString(),
          };
          return opts?.pgTupleReturning
            ? [[{ ...storedProposal }], 1]
            : [{ ...storedProposal }];
        }
        if (
          sql.includes('UPDATE "employee_evolution_proposals"') &&
          sql.includes("'rejected'")
        ) {
          if (
            opts?.failProposalUpdate ||
            !storedProposal ||
            storedProposal.status !== "draft"
          ) {
            return opts?.pgTupleReturning ? [[], 0] : [];
          }
          storedProposal = {
            ...storedProposal,
            status: "rejected",
            resolved_by_user_id: params[0],
            resolved_at: (params[1] as Date).toISOString(),
            resolution_note: params[2],
            updated_at: (params[1] as Date).toISOString(),
          };
          return opts?.pgTupleReturning
            ? [[{ ...storedProposal }], 1]
            : [{ ...storedProposal }];
        }
        if (sql.includes('INSERT INTO "employee_reflection_states"')) {
          currentSalience = {
            ...currentSalience,
            salience_score: 0,
            failure_count: 0,
            rejection_count: 0,
            negative_feedback_count: 0,
            last_reflected_at: (params[1] as Date).toISOString(),
            cooldown_until: params[2]
              ? (params[2] as Date).toISOString()
              : null,
            updated_at: (params[1] as Date).toISOString(),
          };
          return [{ ...currentSalience }];
        }
        return [];
      }),
    } as unknown as EntityManager;

    const dataSource = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes('FROM "employee"')) {
          return [
            {
              id: EMP_ID,
              name: "财务小助手",
              status: opts?.employeeStatus ?? "published",
              currentVersionId: PUBLISHED_VERSION_ID,
            },
          ];
        }
        if (sql.includes('INSERT INTO "employee_reflection_states"')) {
          currentSalience = {
            ...currentSalience,
            salience_score: currentSalience.salience_score + Number(params[1]),
            failure_count: currentSalience.failure_count + Number(params[2]),
            rejection_count:
              currentSalience.rejection_count + Number(params[3]),
            negative_feedback_count:
              currentSalience.negative_feedback_count + Number(params[4]),
            updated_at: new Date().toISOString(),
          };
          return [{ ...currentSalience }];
        }
        return [];
      }),
      transaction: jest.fn(async <T>(cb: (m: EntityManager) => Promise<T>) => {
        const snapshotProposal = storedProposal ? { ...storedProposal } : null;
        txVersionDrafts = [];
        txSopDrafts = [];
        try {
          const res = await cb(em);
          committedVersionDrafts.push(...txVersionDrafts);
          committedSopDrafts.push(...txSopDrafts);
          return res;
        } catch (err) {
          // Simulate PostgreSQL transaction rollback of staged rows
          storedProposal = snapshotProposal;
          txVersionDrafts = [];
          txSopDrafts = [];
          throw err;
        }
      }),
    } as unknown as DataSource;

    const employeeVersionService = {
      createDraft: jest.fn(
        async (employeeId: string, dto: unknown, user: unknown) => {
          createdDrafts.push({ employeeId, dto, user });
          return {
            id: DRAFT_VERSION_ID,
            employeeId,
            version: 3,
            status: "draft",
          } as EmployeeVersion;
        },
      ),
    } as unknown as EmployeeVersionService;

    const sopService = {
      draft: jest.fn(async (input: { slug: string; title: string }) => {
        sopDraftCalls.push(input);
        return {
          id: SOP_DRAFT_ID,
          slug: input.slug,
          title: input.title,
          status: "draft",
        };
      }),
    } as unknown as SopService;

    const audit = {
      log: jest.fn(async (payload: unknown) => {
        auditLogs.push(payload);
      }),
    } as unknown as AuditService;

    const service = new EmployeeEvolutionService(
      proposalRepo,
      stateRepo,
      dataSource,
      employeeVersionService,
      sopService,
      audit,
    );

    return {
      service,
      auditLogs,
      createdDrafts,
      sopDraftCalls,
      committedVersionDrafts,
      committedSopDrafts,
      getStoredProposal: () => storedProposal,
    };
  }

  it("accumulates salience weights (+3 failure, +2 rejection, +2 negative_feedback) and crosses threshold at 10", async () => {
    const { service, auditLogs } = createHarness();

    const r1 = await service.recordSalienceSignal(
      EMP_ID,
      { signalType: "failure" },
      ADMIN_USER,
    );
    expect(r1.weightApplied).toBe(3);
    expect(r1.thresholdCrossed).toBe(false);
    expect(r1.reflectionState.salienceScore).toBe(3);

    const r2 = await service.recordSalienceSignal(
      EMP_ID,
      { signalType: "failure" },
      ADMIN_USER,
    );
    expect(r2.reflectionState.salienceScore).toBe(6);
    expect(r2.thresholdCrossed).toBe(false);

    const r3 = await service.recordSalienceSignal(
      EMP_ID,
      { signalType: "rejection" },
      ADMIN_USER,
    );
    expect(r3.reflectionState.salienceScore).toBe(8);
    expect(r3.thresholdCrossed).toBe(false);

    const r4 = await service.recordSalienceSignal(
      EMP_ID,
      { signalType: "negative_feedback" },
      ADMIN_USER,
    );
    expect(r4.reflectionState.salienceScore).toBe(10);
    expect(r4.thresholdCrossed).toBe(true);
    expect(r4.reflectionRecommended).toBe(true);
    expect(auditLogs).toHaveLength(1);
  });

  it("blocks reflect() during active cooldown unless force=true", async () => {
    const cooldownState = new EmployeeReflectionState();
    cooldownState.employeeId = EMP_ID;
    cooldownState.salienceScore = 12;
    cooldownState.cooldownUntil = new Date(Date.now() + 30 * 60_000);

    const { service } = createHarness({ reflectionState: cooldownState });

    await expect(
      service.reflect(EMP_ID, { force: false }, ADMIN_USER),
    ).rejects.toThrow(AppError);

    const forced = await service.reflect(
      EMP_ID,
      { force: true, cooldownMinutes: 30 },
      ADMIN_USER,
    );
    expect(forced.reflectionState.salienceScore).toBe(0);
    expect(forced.reflectionState.inCooldown).toBe(true);
  });

  it("approves append_lesson atomically by staging a draft EmployeeVersion (never mutating published) and prevents double-approve", async () => {
    const { service, createdDrafts, committedVersionDrafts, auditLogs } =
      createHarness();

    const approved = await service.approveProposal(
      EMP_ID,
      PROPOSAL_ID,
      { resolutionNote: "Looks solid, stage draft for review" },
      ADMIN_USER,
    );

    // Draft is written inside the em transaction rather than out-of-tx employeeVersionService
    expect(createdDrafts).toHaveLength(0);
    expect(committedVersionDrafts).toHaveLength(1);
    expect(approved.proposal.status).toBe("approved");
    expect(approved.proposal.stagedAssetId).toBe(DRAFT_VERSION_ID);
    expect(approved.proposal.resolvedByUserId).toBe("42");
    expect(approved.stagedAsset).toMatchObject({
      kind: "employee_version_draft",
      id: DRAFT_VERSION_ID,
      version: 3,
      status: "draft",
    });
    expect(auditLogs).toHaveLength(1);

    // Second approve must fail with 409 conflict
    await expect(
      service.approveProposal(EMP_ID, PROPOSAL_ID, {}, ADMIN_USER),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT",
    });
  });

  it("approves graduate_to_sop by staging a collision-free draft SOP with evolution convertKey", async () => {
    const { service, sopDraftCalls, committedSopDrafts } = createHarness({
      existingSopSlugs: ["emp-reconcile-playbook"],
      proposalRow: makeProposalRow({
        proposal_type: "graduate_to_sop",
        title: "月结对账 SOP 草案",
        patch_json: {
          slug: "emp-reconcile-playbook",
          title: "月结对账 SOP 草案",
          bodyMarkdown: "# 月结对账\n\n1. 拉取批次",
          frontMatterYaml: "capabilities:\n  - http\nacceptance: []\n",
        },
      }),
    });

    const approved = await service.approveProposal(
      EMP_ID,
      PROPOSAL_ID,
      {},
      ADMIN_USER,
    );

    // SOP draft is written inside the em transaction rather than out-of-tx sopService.draft
    expect(sopDraftCalls).toHaveLength(0);
    expect(committedSopDrafts).toHaveLength(1);
    const inserted = committedSopDrafts[0] as {
      slug: string;
      convertKey: string;
    };
    expect(inserted.slug).not.toBe("emp-reconcile-playbook");
    expect(inserted.slug).toContain("22222222");
    expect(inserted.convertKey).toBe(`evolution:${PROPOSAL_ID}`);
    expect(approved.stagedAsset).toMatchObject({
      kind: "sop_draft",
      id: SOP_DRAFT_ID,
      status: "draft",
    });
  });

  it("unwraps PG [rows, 1] and [[], 0] tuples in approveProposal and rejectProposal and rolls back staged drafts on conflict", async () => {
    // 1. approveProposal unwraps PG [rows, 1]
    const approvePg = createHarness({ pgTupleReturning: true });
    const approved = await approvePg.service.approveProposal(
      EMP_ID,
      PROPOSAL_ID,
      { resolutionNote: "PG tuple approve" },
      ADMIN_USER,
    );
    expect(approved.proposal.status).toBe("approved");
    expect(approved.proposal.resolutionNote).toBe("PG tuple approve");
    expect(approvePg.committedVersionDrafts).toHaveLength(1);

    // 2. approveProposal rejects PG [[], 0] and rolls back staged employee_version draft (zero orphans)
    const approveConflict = createHarness({
      pgTupleReturning: true,
      failProposalUpdate: true,
    });
    await expect(
      approveConflict.service.approveProposal(
        EMP_ID,
        PROPOSAL_ID,
        {},
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT",
    });
    expect(approveConflict.committedVersionDrafts).toHaveLength(0);
    expect(approveConflict.createdDrafts).toHaveLength(0);

    // 3. approveProposal for graduate_to_sop rolls back staged SOP draft on PG [[], 0] (zero orphans)
    const sopConflict = createHarness({
      pgTupleReturning: true,
      failProposalUpdate: true,
      proposalRow: makeProposalRow({
        proposal_type: "graduate_to_sop",
        title: "回滚测试 SOP",
        patch_json: {
          slug: "rollback-test-sop",
          title: "回滚测试 SOP",
          bodyMarkdown: "# Test",
        },
      }),
    });
    await expect(
      sopConflict.service.approveProposal(EMP_ID, PROPOSAL_ID, {}, ADMIN_USER),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT",
    });
    expect(sopConflict.committedSopDrafts).toHaveLength(0);
    expect(sopConflict.sopDraftCalls).toHaveLength(0);

    // 4. rejectProposal unwraps PG [rows, 1] and rejects PG [[], 0]
    const rejectPg = createHarness({ pgTupleReturning: true });
    const rejected = await rejectPg.service.rejectProposal(
      EMP_ID,
      PROPOSAL_ID,
      { resolutionNote: "PG tuple reject" },
      ADMIN_USER,
    );
    expect(rejected.status).toBe("rejected");
    expect(rejected.resolutionNote).toBe("PG tuple reject");

    const rejectConflict = createHarness({
      pgTupleReturning: true,
      failProposalUpdate: true,
    });
    await expect(
      rejectConflict.service.rejectProposal(
        EMP_ID,
        PROPOSAL_ID,
        {},
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT",
    });
  });

  it("rejects approval on archived employees and handles rejectProposal cleanly", async () => {
    const archivedHarness = createHarness({ employeeStatus: "archived" });
    await expect(
      archivedHarness.service.approveProposal(
        EMP_ID,
        PROPOSAL_ID,
        {},
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_EVOLUTION_EMPLOYEE_ARCHIVED",
    });

    const rejectHarness = createHarness();
    const rejected = await rejectHarness.service.rejectProposal(
      EMP_ID,
      PROPOSAL_ID,
      { resolutionNote: "Not general enough" },
      ADMIN_USER,
    );
    expect(rejected.status).toBe("rejected" satisfies EvolutionProposalStatus);
    expect(rejected.resolvedByUserId).toBe("42");
    expect(rejected.resolutionNote).toBe("Not general enough");
    expect(rejectHarness.auditLogs).toHaveLength(1);
  });
});
