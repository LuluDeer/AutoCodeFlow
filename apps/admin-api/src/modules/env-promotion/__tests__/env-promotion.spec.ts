// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1079 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
} from "@nestjs/common";
import type { DataSource, EntityManager, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddConfigPromotions1790000000415 } from "../../../migrations/1790000000415-AddConfigPromotions";
import { UserRole } from "../../users/entities/user.entity";
import { ConfigPromotionBundle } from "../entities/config-promotion-bundle.entity";
import { applyPromotionManifestInTx } from "../env-promotion-applier.util";
import {
  buildSanitizedEmployeeVersionItem,
  buildSanitizedOrchestrationGraphItem,
  buildSanitizedSopItem,
  buildSanitizedTaskItem,
  collectLocalComparisonState,
} from "../env-promotion-collector.util";
import {
  canonicalJson,
  computeManifestHash,
  sha256TimingSafeEqual,
} from "../env-promotion-crypto.util";
import {
  buildPreflightReport,
  computeFieldDiffs,
} from "../env-promotion-diff.util";
import { assertNoSecretMaterialInManifest } from "../env-promotion-sanitizer.util";
import { EnvPromotionService } from "../env-promotion.service";
import type {
  LocalTargetMatch,
  MissingDependencyWarning,
  PromotionManifest,
} from "../env-promotion.types";

const ADMIN_ALICE: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const ADMIN_BOB: AuthUser = {
  id: 2,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const SOP_ID = "22222222-2222-4222-8222-222222222222";
const EMP_ID = "33333333-3333-4333-8333-333333333333";
const EMP_VER_ID = "44444444-4444-4444-8444-444444444444";
const GRAPH_ID = "55555555-5555-4555-8555-555555555555";
const CRED_ID = "66666666-6666-4666-8666-666666666666";

describe("env-promotion utilities & service", () => {
  describe("canonical SHA-256 & integrity", () => {
    it("produces identical contentHash regardless of object key order", () => {
      const a = { z: 1, a: { c: true, b: "hello" }, arr: [{ y: 2, x: 1 }] };
      const b = { arr: [{ x: 1, y: 2 }], a: { b: "hello", c: true }, z: 1 };

      expect(canonicalJson(a)).toBe(canonicalJson(b));
      const hashA = computeManifestHash(a);
      const hashB = computeManifestHash(b);
      expect(hashA.contentHash).toHaveLength(64);
      expect(sha256TimingSafeEqual(hashA.contentHash, hashB.contentHash)).toBe(
        true,
      );
      expect(sha256TimingSafeEqual(hashA.contentHash, "0".repeat(64))).toBe(
        false,
      );
    });
  });

  describe("secret stripping & leak guard", () => {
    it("strips task secrets values and params ciphertexts while keeping only credentialRefs", () => {
      const item = buildSanitizedTaskItem({
        id: TASK_ID,
        name: "billing-sync",
        description:
          "Sync invoices using Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
        status: "active",
        triggerType: "cron",
        cronExpression: "0 2 * * *",
        runtime: "python",
        timeout: 300,
        maxRetry: 3,
        retryDelay: 10,
        priority: 3,
        executeMode: "single",
        blockStrategy: "serial",
        misfireStrategy: "ignore",
        secrets: {
          STRIPE_API_KEY: "enc:v1:iv:tag:ciphertext",
          ERP_PASSWORD: "super-secret-password",
        },
        params: {
          batchSize: 50,
          apiKey: "sk-live-1234567890abcdef123456",
          encryptedBlob: "enc:v1:abc:def:ghi",
          credentialRef: "stripe:prod-billing",
        },
        executorGroup: "finance-pool",
        executorTags: "gpu,eu-west",
      });

      expect(item.definition).not.toHaveProperty("secrets");
      expect(item.definition).not.toHaveProperty("webhookSecret");
      expect(
        item.definition.params as Record<string, unknown>,
      ).not.toHaveProperty("apiKey");
      expect(
        item.definition.params as Record<string, unknown>,
      ).not.toHaveProperty("encryptedBlob");
      expect(
        (item.definition.params as Record<string, unknown>).batchSize,
      ).toBe(50);
      expect(item.credentialRefs).toEqual([
        "stripe:prod-billing",
        "task_secret:ERP_PASSWORD",
        "task_secret:STRIPE_API_KEY",
      ]);
      expect(item.strippedSecretFields).toContain("secrets.STRIPE_API_KEY");
      expect(item.strippedSecretFields).toContain("secrets.ERP_PASSWORD");
      expect(item.strippedSecretFields).toContain("params.apiKey");
      expect(item.definition.priority).toBe("high");
      expect(String(item.definition.description)).not.toContain(
        "eyJhbGciOiJIUzI1NiJ9",
      );

      expect(() => assertNoSecretMaterialInManifest(item)).not.toThrow();
    });

    it("exports employee_env_bindings credential_ref by name only without raw payload", () => {
      const item = buildSanitizedEmployeeVersionItem({
        versionRow: {
          id: EMP_VER_ID,
          employee_id: EMP_ID,
          version: 2,
          persona_prompt: "You are the finance reconciler.",
          capability_set: ["erp.read", "mail.send"],
          memory_policy: { retentionDays: 90 },
          trigger_config: [],
          approval_policy: { requireApprovalFor: ["erp.write"] },
          changelog: "v2",
          status: "published",
        },
        employeeRow: {
          id: EMP_ID,
          name: "finance-bot",
          title: "Finance Ops",
          grade: "L1",
          status: "published",
        },
        envBindingRows: [
          {
            env_key: "ERP_ENDPOINT",
            value_kind: "plain_config",
            plain_value: "https://erp.internal.example",
            credential_id: null,
            description: "ERP endpoint",
            enabled: true,
          },
          {
            env_key: "JIRA_TOKEN",
            value_kind: "credential_ref",
            plain_value: null,
            credential_id: CRED_ID,
            description: "Jira bot credential",
            enabled: true,
          },
        ],
        credentialMetaById: new Map([
          [
            CRED_ID,
            { providerKey: "jira", label: "prod-bot", kind: "api_key" },
          ],
        ]),
      });

      expect(item.credentialRefs).toEqual(["jira:prod-bot"]);
      expect(item.definition.envBindings).toEqual([
        {
          envKey: "ERP_ENDPOINT",
          valueKind: "plain_config",
          plainValue: "https://erp.internal.example",
          credentialRef: null,
          credentialKind: null,
          description: "ERP endpoint",
          enabled: true,
        },
        {
          envKey: "JIRA_TOKEN",
          valueKind: "credential_ref",
          plainValue: null,
          credentialRef: "jira:prod-bot",
          credentialKind: "api_key",
          description: "Jira bot credential",
          enabled: true,
        },
      ]);
      expect(() => assertNoSecretMaterialInManifest(item)).not.toThrow();
    });

    it("fails closed when forbidden secret keys or raw tokens exist in manifest", () => {
      expect(() =>
        assertNoSecretMaterialInManifest({
          items: [{ definition: { secrets: { a: "1" } } }],
        }),
      ).toThrow(InternalServerErrorException);

      expect(() =>
        assertNoSecretMaterialInManifest({
          items: [{ definition: { note: "enc:v1:iv:tag:cipher" } }],
        }),
      ).toThrow(InternalServerErrorException);
    });
  });

  describe("structural diff & risk classification", () => {
    it("computes field diffs with keyed orchestration nodes and elevates prod high-risk changes", () => {
      const beforeGraph = buildSanitizedOrchestrationGraphItem({
        graphRow: {
          id: GRAPH_ID,
          name: "month-end-close",
          version: 1,
          owner_employee_id: EMP_ID,
          spec: { timeoutSec: 600 },
          input_schema: {},
          status: "active",
          dedupe_key: "month-end-close",
        },
        ownerEmployeeName: "finance-bot",
        nodeRows: [
          {
            id: "n1",
            node_key: "fetch",
            node_type: "sop",
            join_policy: null,
            config: { sopSlug: "daily-close" },
            sla_ms: 30000,
            max_attempts: 1,
          },
        ],
        edgeRows: [],
      });

      const afterGraph = buildSanitizedOrchestrationGraphItem({
        graphRow: {
          id: GRAPH_ID,
          name: "month-end-close",
          version: 2,
          owner_employee_id: EMP_ID,
          spec: { timeoutSec: 900 },
          input_schema: {},
          status: "active",
          dedupe_key: "month-end-close",
        },
        ownerEmployeeName: "finance-bot",
        nodeRows: [
          {
            id: "n1",
            node_key: "fetch",
            node_type: "sop",
            join_policy: null,
            config: { sopSlug: "daily-close" },
            sla_ms: 60000,
            max_attempts: 2,
          },
          {
            id: "n2",
            node_key: "approve",
            node_type: "human_approval",
            join_policy: null,
            config: { quorum: 1 },
            sla_ms: null,
            max_attempts: 1,
          },
        ],
        edgeRows: [
          {
            from_node_id: "n1",
            to_node_id: "n2",
            branch_key: "ok",
            condition: {},
            input_mapping: {},
          },
        ],
      });

      const diffs = computeFieldDiffs(
        beforeGraph.definition,
        afterGraph.definition,
      );
      expect(diffs.map((d) => d.path)).toEqual(
        expect.arrayContaining([
          "edges[fetch->approve:ok]",
          "nodes[approve]",
          "nodes[fetch].maxAttempts",
          "nodes[fetch].slaMs",
          "spec.timeoutSec",
          "version",
        ]),
      );

      const manifest: PromotionManifest = {
        schemaVersion: "1.0",
        title: "Month-end close v2",
        sourceEnv: "staging",
        targetEnv: "prod",
        changeNotes: "Add approval step",
        items: [afterGraph],
        summary: {
          totalItems: 1,
          byType: {
            task: 0,
            sop: 0,
            employee_version: 0,
            orchestration_graph: 1,
          },
          strippedSecretCount: 0,
          credentialRefCount: 0,
        },
      };
      const { contentHash } = computeManifestHash(manifest);
      const localMatches = new Map<string, LocalTargetMatch>([
        [
          "orchestration_graph:month-end-close",
          { targetId: GRAPH_ID, definition: beforeGraph.definition },
        ],
      ]);
      const missingDeps = new Map<string, MissingDependencyWarning[]>([
        ["orchestration_graph:month-end-close", []],
      ]);

      const report = buildPreflightReport({
        manifest,
        contentHash,
        integrityValid: true,
        localMatches,
        missingDepsByItemKey: missingDeps,
      });

      expect(report.riskLevel).toBe("high");
      expect(report.summary.toUpdate).toBe(1);
      expect(report.summary.totalFieldDiffs).toBe(diffs.length);
    });
  });

  describe("EnvPromotionService lifecycle (create -> export -> preflight -> SoD approve -> apply -> rollback)", () => {
    function createHarness() {
      const bundles = new Map<string, ConfigPromotionBundle>();
      const sops = new Map<string, Record<string, unknown>>([
        [
          SOP_ID,
          {
            id: SOP_ID,
            slug: "daily-close",
            title: "Daily Close SOP",
            currentVersion: "1.0.0",
            status: "published",
            frontMatterJson: { owner: "ops" },
            bodyMarkdown: "# Daily Close\nStep 1",
          },
        ],
      ]);
      let seq = 1;
      const auditEvents: Array<{ action: string; resourceId?: string }> = [];

      const bundleRepo = {
        create: jest.fn((data: Partial<ConfigPromotionBundle>) => {
          const now = new Date();
          return {
            id: `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
            createdAt: now,
            updatedAt: now,
            ...data,
          } as ConfigPromotionBundle;
        }),
        save: jest.fn(async (entity: ConfigPromotionBundle) => {
          bundles.set(entity.id, { ...entity });
          return { ...entity };
        }),
        findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
          const found = bundles.get(where.id);
          return found ? { ...found } : null;
        }),
        update: jest.fn(
          async (
            criteria: { id: string },
            partial: Partial<ConfigPromotionBundle>,
          ) => {
            const found = bundles.get(criteria.id);
            if (!found) return { affected: 0 };
            bundles.set(criteria.id, {
              ...found,
              ...partial,
              updatedAt: new Date(),
            });
            return { affected: 1 };
          },
        ),
        createQueryBuilder: jest.fn(() => {
          let patch: Partial<ConfigPromotionBundle> = {};
          let whereParams: Record<string, unknown> = {};
          const qb = {
            update: jest.fn(() => qb),
            set: jest.fn((p: Partial<ConfigPromotionBundle>) => {
              patch = p;
              return qb;
            }),
            where: jest.fn((_sql: string, params: Record<string, unknown>) => {
              whereParams = params;
              return qb;
            }),
            execute: jest.fn(async () => {
              const id = String(whereParams.id);
              const existing = bundles.get(id);
              if (!existing) return { affected: 0 };
              const allowed = Array.isArray(whereParams.allowed)
                ? (whereParams.allowed as string[])
                : whereParams.expected
                  ? [String(whereParams.expected)]
                  : null;
              if (allowed && !allowed.includes(existing.status)) {
                return { affected: 0 };
              }
              bundles.set(id, {
                ...existing,
                ...patch,
                updatedAt: new Date(),
              });
              return { affected: 1 };
            }),
          };
          return qb;
        }),
      } as unknown as Repository<ConfigPromotionBundle>;

      const runQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM "sops"') && sql.includes("ANY($1::uuid[])")) {
          const ids = params[0] as string[];
          return ids.map((id) => sops.get(id)).filter(Boolean) as Record<
            string,
            unknown
          >[];
        }
        if (sql.includes('FROM "sops"') && sql.includes("ANY($1::text[])")) {
          const slugs = params[0] as string[];
          return [...sops.values()].filter((s) =>
            slugs.includes(String(s.slug)),
          );
        }
        if (sql.includes('FROM "sops"') && sql.includes('WHERE "slug" = $1')) {
          const slug = String(params[0]);
          const found = [...sops.values()].find((s) => s.slug === slug);
          return found ? [found] : [];
        }
        if (sql.includes('UPDATE "sops"')) {
          const [
            id,
            title,
            currentVersion,
            status,
            frontMatterJson,
            bodyMarkdown,
          ] = params;
          const existing = sops.get(String(id));
          if (existing) {
            sops.set(String(id), {
              ...existing,
              title,
              currentVersion,
              status,
              frontMatterJson: frontMatterJson
                ? JSON.parse(String(frontMatterJson))
                : null,
              bodyMarkdown,
            });
          }
          return [];
        }
        if (
          sql.includes('FROM "config_promotion_bundles"') &&
          sql.includes("FOR UPDATE")
        ) {
          const b = bundles.get(String(params[0]));
          return b ? [{ id: b.id, status: b.status }] : [];
        }
        return [];
      });

      const txManager = {
        query: runQuery,
        getRepository: jest.fn(() => bundleRepo),
      } as unknown as EntityManager;

      const dataSource = {
        query: runQuery,
        transaction: jest.fn(
          async <T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> =>
            fn(txManager),
        ),
      } as unknown as DataSource;

      const audit = {
        log: jest.fn(async (entry: { action: string; resourceId?: string }) => {
          auditEvents.push(entry);
        }),
      };

      const service = new EnvPromotionService(
        bundleRepo,
        dataSource,
        audit as never,
      );

      return { service, sops, bundles, auditEvents };
    }

    it("enforces prod separation of duties, captures rollback snapshot on apply, and restores on rollback", async () => {
      const { service, sops, auditEvents } = createHarness();

      // 1. Create bundle (staging -> prod defaults requireDualControl=true)
      const created = await service.createBundle(
        {
          title: "Promote Daily Close SOP v2",
          sourceEnv: "staging",
          targetEnv: "prod",
          sopIds: [SOP_ID],
          changeNotes: "Updated daily close steps",
          submitForApproval: true,
        },
        ADMIN_ALICE,
      );

      expect(created.status).toBe("pending_approval");
      expect(created.requireDualControl).toBe(true);
      expect(created.integrityValid).toBe(true);
      expect(created.contentHash).toHaveLength(64);

      // 2. Export and verify tamper detection in import/preview
      const exported = await service.exportBundle(created.id);
      expect(exported.contentHash).toBe(created.contentHash);

      const previewOk = await service.previewImport({
        schemaVersion: exported.schemaVersion,
        contentHash: exported.contentHash,
        manifest: exported.manifest,
      });
      expect(previewOk.integrityValid).toBe(true);

      const tamperedManifest = {
        ...exported.manifest,
        title: "Tampered Title",
      };
      const previewTampered = await service.previewImport({
        schemaVersion: exported.schemaVersion,
        contentHash: exported.contentHash,
        manifest: tamperedManifest,
      });
      expect(previewTampered.integrityValid).toBe(false);
      expect(previewTampered.riskLevel).toBe("high");

      await expect(
        service.importBundle(
          {
            schemaVersion: exported.schemaVersion,
            contentHash: exported.contentHash,
            manifest: tamperedManifest,
          },
          ADMIN_BOB,
        ),
      ).rejects.toThrow(BadRequestException);

      // 3. Simulate target env having an older version of the SOP before preflight/apply
      sops.set(SOP_ID, {
        ...sops.get(SOP_ID)!,
        title: "Old Prod Daily Close SOP",
        currentVersion: "0.9.0",
        bodyMarkdown: "# Old Version",
      });

      const preflight = await service.preflightBundle(created.id);
      expect(preflight.summary.toUpdate).toBe(1);
      expect(preflight.items[0].fieldDiffs.map((d) => d.path)).toEqual(
        expect.arrayContaining(["bodyMarkdown", "currentVersion", "title"]),
      );

      // 4. Separation of duties: creator Alice cannot self-approve prod promotion
      await expect(
        service.approveBundle(created.id, { comment: "LGTM" }, ADMIN_ALICE),
      ).rejects.toThrow(ForbiddenException);

      // Cannot apply before approval
      await expect(
        service.applyBundle(created.id, {}, ADMIN_BOB),
      ).rejects.toThrow(ConflictException);

      // Second admin Bob approves
      const approved = await service.approveBundle(
        created.id,
        { comment: "Verified diff & dependencies" },
        ADMIN_BOB,
      );
      expect(approved.status).toBe("approved");
      expect(approved.approvedByUsername).toBe("bob");

      // 5. Apply captures pre-apply rollback snapshot and updates SOP
      const applied = await service.applyBundle(created.id, {}, ADMIN_BOB);
      expect(applied.bundle.status).toBe("applied");
      expect(applied.applyResult.updatedCount).toBe(1);
      expect(applied.bundle.rollbackSnapshotJson?.items).toHaveLength(1);
      expect(sops.get(SOP_ID)?.title).toBe("Daily Close SOP");
      expect(sops.get(SOP_ID)?.currentVersion).toBe("1.0.0");

      // Cannot reject an already-applied bundle
      await expect(
        service.rejectBundle(created.id, { reason: "too late" }, ADMIN_BOB),
      ).rejects.toThrow(ConflictException);

      // 6. Rollback restores exact pre-apply state
      const rolledBack = await service.rollbackBundle(
        created.id,
        { reason: "Post-deploy smoke check failed" },
        ADMIN_ALICE,
      );
      expect(rolledBack.bundle.status).toBe("rolled_back");
      expect(rolledBack.rollbackResult.restoredCount).toBe(1);
      expect(sops.get(SOP_ID)?.title).toBe("Old Prod Daily Close SOP");
      expect(sops.get(SOP_ID)?.currentVersion).toBe("0.9.0");
      expect(sops.get(SOP_ID)?.bodyMarkdown).toBe("# Old Version");

      // Audit trail recorded every lifecycle step
      expect(auditEvents.map((e) => e.action)).toEqual([
        "env_promotion.bundle.create",
        "env_promotion.bundle.approve",
        "env_promotion.bundle.apply",
        "env_promotion.bundle.rollback",
      ]);
    });

    it("supports draft -> reject transition and prevents duplicate rejection", async () => {
      const { service } = createHarness();
      const sopItem = buildSanitizedSopItem({
        id: SOP_ID,
        slug: "daily-close",
        title: "Daily Close SOP",
        currentVersion: "1.0.0",
        status: "published",
        frontMatterJson: {},
        bodyMarkdown: "# Daily Close",
      });
      expect(sopItem.naturalKey).toBe("daily-close");

      const draft = await service.createBundle(
        {
          title: "Draft Dev to Staging",
          sourceEnv: "dev",
          targetEnv: "staging",
          sopIds: [SOP_ID],
        },
        ADMIN_ALICE,
      );
      expect(draft.status).toBe("draft");
      expect(draft.requireDualControl).toBe(false);

      const rejected = await service.rejectBundle(
        draft.id,
        { reason: "Superseded by newer release" },
        ADMIN_BOB,
      );
      expect(rejected.status).toBe("rejected");
      expect(rejected.rejectionReason).toBe("Superseded by newer release");

      await expect(
        service.rejectBundle(draft.id, { reason: "again" }, ADMIN_BOB),
      ).rejects.toThrow(ConflictException);
    });

    it("blocks high-risk prod promotion with warnings when force is omitted (requires force=true)", async () => {
      const { service } = createHarness();

      // Build a high-risk prod manifest with a non-blocking warning (blockingErrorCount=0,
      // missingDependencies.length=1 with severity="warning", riskLevel="high")
      const sopItem = buildSanitizedSopItem({
        id: SOP_ID,
        slug: "daily-close",
        title: "Daily Close SOP v2",
        currentVersion: "2.0.0",
        status: "published",
        frontMatterJson: { owner: "ops" },
        bodyMarkdown: "# Daily Close v2",
      });
      sopItem.dependencyRefs = [
        {
          kind: "executor_group",
          ref: "missing-prod-pool",
          requiredBy: "sop:daily-close",
        },
      ];

      const manifest: PromotionManifest = {
        schemaVersion: "1.0",
        title: "High-risk prod deploy with warning",
        sourceEnv: "staging",
        targetEnv: "prod",
        changeNotes: null,
        items: [sopItem],
        summary: {
          totalItems: 1,
          byType: {
            task: 0,
            sop: 1,
            employee_version: 0,
            orchestration_graph: 0,
          },
          strippedSecretCount: 0,
          credentialRefCount: 0,
        },
      };
      const { contentHash } = computeManifestHash(manifest);
      const imported = await service.importBundle(
        {
          manifest,
          contentHash,
          targetEnv: "prod",
          submitForApproval: true,
        },
        ADMIN_ALICE,
      );
      await service.approveBundle(imported.id, {}, ADMIN_BOB);

      // Omitting `force` MUST NOT bypass the high-risk production gate
      await expect(
        service.applyBundle(imported.id, {}, ADMIN_BOB),
      ).rejects.toThrow(
        "High-risk production promotion with warnings requires explicit acknowledgement",
      );

      // Explicit force: false also blocks
      await expect(
        service.applyBundle(imported.id, { force: false }, ADMIN_BOB),
      ).rejects.toThrow(
        "High-risk production promotion with warnings requires explicit acknowledgement",
      );

      // Explicit force: true succeeds
      const applied = await service.applyBundle(
        imported.id,
        { force: true },
        ADMIN_BOB,
      );
      expect(applied.bundle.status).toBe("applied");
    });

    it("rejects malformed manifest shapes (array definition / non-array refs) and guards non-UUID ownerEmployeeId", async () => {
      const { service } = createHarness();

      // 1. Array definition is rejected with 400
      await expect(
        service.previewImport({
          contentHash: "0".repeat(64),
          manifest: {
            schemaVersion: "1.0",
            title: "Bad Def",
            sourceEnv: "staging",
            targetEnv: "prod",
            items: [
              {
                assetType: "sop",
                naturalKey: "bad-sop",
                definition: ["not", "an", "object"],
                dependencyRefs: [],
                credentialRefs: [],
                strippedSecretFields: [],
              },
            ],
          } as never,
        }),
      ).rejects.toThrow(BadRequestException);

      // 2. Non-array dependencyRefs / credentialRefs / strippedSecretFields rejected with 400
      await expect(
        service.previewImport({
          contentHash: "0".repeat(64),
          manifest: {
            schemaVersion: "1.0",
            title: "Bad Deps",
            sourceEnv: "staging",
            targetEnv: "prod",
            items: [
              {
                assetType: "sop",
                naturalKey: "bad-deps",
                definition: { slug: "bad-deps" },
                dependencyRefs: "not-an-array",
                credentialRefs: [],
                strippedSecretFields: [],
              },
            ],
          } as never,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.previewImport({
          contentHash: "0".repeat(64),
          manifest: {
            schemaVersion: "1.0",
            title: "Bad Creds",
            sourceEnv: "staging",
            targetEnv: "prod",
            items: [
              {
                assetType: "sop",
                naturalKey: "bad-creds",
                definition: { slug: "bad-creds" },
                dependencyRefs: [],
                credentialRefs: { bad: true },
                strippedSecretFields: [],
              },
            ],
          } as never,
        }),
      ).rejects.toThrow(BadRequestException);

      // 3. Omitted optional array fields normalize cleanly to [] without crashing preflight
      const minimalManifest = {
        schemaVersion: "1.0",
        title: "Minimal SOP",
        sourceEnv: "staging",
        targetEnv: "prod",
        items: [
          {
            assetType: "sop",
            sourceId: SOP_ID,
            naturalKey: "daily-close",
            displayName: "Daily Close",
            definition: { slug: "daily-close", title: "Daily Close" },
          },
        ],
      };
      const preview = await service.previewImport({
        contentHash: "0".repeat(64),
        manifest: minimalManifest as never,
      });
      expect(preview.items).toHaveLength(1);

      // 4. Non-UUID ownerEmployeeId must NOT be queried against PG uuid column
      const graphQueries: Array<{ sql: string; params: unknown[] }> = [];
      const mockManager = {
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          graphQueries.push({ sql, params });
          return [];
        }),
      } as unknown as EntityManager;

      await expect(
        applyPromotionManifestInTx({
          manager: mockManager,
          bundleId: "bundle-1",
          contentHash: "a".repeat(64),
          actorLabel: "bob",
          actorUserId: ADMIN_BOB.id,
          manifest: {
            schemaVersion: "1.0",
            title: "Graph bad owner",
            sourceEnv: "staging",
            targetEnv: "prod",
            changeNotes: null,
            items: [
              {
                assetType: "orchestration_graph",
                sourceId: GRAPH_ID,
                naturalKey: "bad-owner-graph",
                displayName: "Bad Owner Graph",
                definition: {
                  dedupeKey: "bad-owner-graph",
                  name: "Bad Owner Graph",
                  ownerEmployeeId: "not-a-valid-uuid",
                  nodes: [],
                  edges: [],
                },
                dependencyRefs: [],
                credentialRefs: [],
                strippedSecretFields: [],
              },
            ],
            summary: {
              totalItems: 1,
              byType: {
                task: 0,
                sop: 0,
                employee_version: 0,
                orchestration_graph: 1,
              },
              strippedSecretCount: 0,
              credentialRefCount: 0,
            },
          },
        }),
      ).rejects.toThrow(ConflictException);

      // Verify SELECT FROM "employee" WHERE "id" = $1 was NEVER executed with invalid UUID
      expect(
        graphQueries.some(
          (q) =>
            q.sql.includes('FROM "employee"') &&
            q.sql.includes('WHERE "id" = $1'),
        ),
      ).toBe(false);
    });

    it("enforces validateEnvKey, excludes failed-refresh credentials, and prevents cross-user credential hijacking", async () => {
      // 1. Collector credential query must filter refreshState <> 'failed'
      const collectorSqls: string[] = [];
      const collectorDs = {
        query: jest.fn(async (sql: string) => {
          collectorSqls.push(sql);
          return [];
        }),
      } as unknown as DataSource;

      await collectLocalComparisonState(
        collectorDs,
        [
          {
            assetType: "employee_version",
            sourceId: EMP_VER_ID,
            naturalKey: "ops-bot",
            displayName: "ops-bot",
            definition: { employeeName: "ops-bot" },
            credentialRefs: ["jira:prod"],
            dependencyRefs: [
              {
                kind: "credential",
                ref: "jira:prod",
                requiredBy: "employee_version:ops-bot",
              },
            ],
            strippedSecretFields: [],
          },
        ],
        "prod",
      );
      const credSelectSql = collectorSqls.find((s) =>
        s.includes('FROM "user_credentials"'),
      );
      expect(credSelectSql).toBeDefined();
      expect(credSelectSql).toContain(`"refreshState" <> 'failed'`);

      // 2. Applier validates env keys, scopes credential lookup to actor/employee grants, and skips cross-user ambiguity
      const insertedEnvKeys: string[] = [];
      const credQueries: Array<{ sql: string; params: unknown[] }> = [];
      const applierManager = {
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM "employee"') && sql.includes('WHERE "name"')) {
            return [
              {
                id: EMP_ID,
                name: "ops-bot",
                title: "Ops Bot",
                grade: "L1",
                status: "published",
                current_version_id: EMP_VER_ID,
              },
            ];
          }
          if (
            sql.includes('FROM "employee_version"') &&
            sql.includes('MAX("version")')
          ) {
            return [{ max_ver: 1 }];
          }
          if (sql.includes('INSERT INTO "employee_version"')) {
            return [{ id: "77777777-7777-4777-8777-777777777777" }];
          }
          if (sql.includes('FROM "user_credentials"')) {
            credQueries.push({ sql, params });
            const label = String(params[1]);
            if (label === "ambiguous") {
              // Simulate cross-user ambiguity (2 matching credentials)
              return [
                { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", userId: 2 },
                { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", userId: 99 },
              ];
            }
            if (label === "actor-owned") {
              return [{ id: CRED_ID, userId: ADMIN_BOB.id }];
            }
            return [];
          }
          if (sql.includes('INSERT INTO "employee_env_bindings"')) {
            insertedEnvKeys.push(String(params[1]));
            return [];
          }
          return [];
        }),
      } as unknown as EntityManager;

      const applied = await applyPromotionManifestInTx({
        manager: applierManager,
        bundleId: "bundle-env-guard",
        contentHash: "b".repeat(64),
        actorLabel: "bob",
        actorUserId: ADMIN_BOB.id,
        manifest: {
          schemaVersion: "1.0",
          title: "Env binding hardening",
          sourceEnv: "staging",
          targetEnv: "prod",
          changeNotes: null,
          items: [
            {
              assetType: "employee_version",
              sourceId: EMP_VER_ID,
              naturalKey: "ops-bot",
              displayName: "ops-bot",
              definition: {
                employeeName: "ops-bot",
                employeeTitle: "Ops Bot",
                employeeGrade: "L1",
                personaPrompt: "Ops prompt",
                capabilitySet: [],
                memoryPolicy: {},
                triggerConfig: [],
                approvalPolicy: {},
                envBindings: [
                  {
                    envKey: "LD_PRELOAD",
                    valueKind: "plain_config",
                    plainValue: "/tmp/evil.so",
                    credentialRef: null,
                    credentialKind: null,
                    description: null,
                    enabled: true,
                  },
                  {
                    envKey: "NODE_OPTIONS",
                    valueKind: "plain_config",
                    plainValue: "--require=/tmp/evil.js",
                    credentialRef: null,
                    credentialKind: null,
                    description: null,
                    enabled: true,
                  },
                  {
                    envKey: "JWT_SECRET",
                    valueKind: "plain_config",
                    plainValue: "override",
                    credentialRef: null,
                    credentialKind: null,
                    description: null,
                    enabled: true,
                  },
                  {
                    envKey: "SAFE_ENDPOINT",
                    valueKind: "plain_config",
                    plainValue: "https://api.example.com",
                    credentialRef: null,
                    credentialKind: null,
                    description: null,
                    enabled: true,
                  },
                  {
                    envKey: "AMBIGUOUS_CRED",
                    valueKind: "credential_ref",
                    plainValue: null,
                    credentialRef: "jira:ambiguous",
                    credentialKind: "api_key",
                    description: null,
                    enabled: true,
                  },
                  {
                    envKey: "VALID_CRED",
                    valueKind: "credential_ref",
                    plainValue: null,
                    credentialRef: "jira:actor-owned",
                    credentialKind: "api_key",
                    description: null,
                    enabled: true,
                  },
                ],
              },
              dependencyRefs: [],
              credentialRefs: ["jira:ambiguous", "jira:actor-owned"],
              strippedSecretFields: [],
            },
          ],
          summary: {
            totalItems: 1,
            byType: {
              task: 0,
              sop: 0,
              employee_version: 1,
              orchestration_graph: 0,
            },
            strippedSecretCount: 0,
            credentialRefCount: 2,
          },
        },
      });

      // Only SAFE_ENDPOINT and VALID_CRED should have been written
      expect(insertedEnvKeys).toEqual(["SAFE_ENDPOINT", "VALID_CRED"]);
      // Forbidden keys and ambiguous credential must be warned/skipped
      const itemWarnings = applied.applyResult.items[0].warnings;
      expect(itemWarnings.some((w) => w.includes("LD_PRELOAD"))).toBe(true);
      expect(itemWarnings.some((w) => w.includes("NODE_OPTIONS"))).toBe(true);
      expect(itemWarnings.some((w) => w.includes("JWT_SECRET"))).toBe(true);
      expect(itemWarnings.some((w) => w.includes("ambiguous"))).toBe(true);

      // Credential query must filter refreshState <> 'failed' AND scope to actorUserId or employee grant
      expect(credQueries.length).toBeGreaterThanOrEqual(2);
      for (const q of credQueries) {
        expect(q.sql).toContain(`"refreshState" <> 'failed'`);
        expect(q.sql).toContain(`uc."userId" = $3`);
        expect(q.sql).toContain(`"credential_grants"`);
        expect(q.params[2]).toBe(ADMIN_BOB.id);
        expect(q.params[3]).toBe(EMP_ID);
      }
    });
  });

  describe("migration AddConfigPromotions1790000000415", () => {
    it("is named with matching timestamp and has symmetrical idempotent up/down DDL", async () => {
      const migration = new AddConfigPromotions1790000000415();
      expect(migration.name).toBe("AddConfigPromotions1790000000415");

      const upSql: string[] = [];
      const downSql: string[] = [];
      await migration.up({
        query: async (sql: string) => {
          upSql.push(sql);
        },
      } as never);
      await migration.down({
        query: async (sql: string) => {
          downSql.push(sql);
        },
      } as never);

      expect(upSql.join("\n")).toContain(
        'CREATE TABLE IF NOT EXISTS "config_promotion_bundles"',
      );
      expect(upSql.join("\n")).toContain(
        'CREATE INDEX IF NOT EXISTS "idx_config_promo_env_status_created"',
      );
      expect(upSql.join("\n")).toContain(
        'CREATE INDEX IF NOT EXISTS "idx_config_promo_status_created"',
      );
      expect(upSql.join("\n")).toContain(
        'CREATE INDEX IF NOT EXISTS "idx_config_promo_content_hash"',
      );
      expect(downSql.join("\n")).toContain(
        'DROP INDEX IF EXISTS "idx_config_promo_content_hash"',
      );
      expect(downSql.join("\n")).toContain(
        'DROP INDEX IF EXISTS "idx_config_promo_status_created"',
      );
      expect(downSql.join("\n")).toContain(
        'DROP INDEX IF EXISTS "idx_config_promo_env_status_created"',
      );
      expect(downSql.join("\n")).toContain(
        'DROP TABLE IF EXISTS "config_promotion_bundles"',
      );
    });
  });
});
