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
import {
  buildSanitizedEmployeeVersionItem,
  buildSanitizedOrchestrationGraphItem,
  buildSanitizedSopItem,
  buildSanitizedTaskItem,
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
