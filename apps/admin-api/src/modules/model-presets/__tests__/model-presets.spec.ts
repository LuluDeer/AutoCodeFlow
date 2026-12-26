import { ConflictException, NotFoundException } from "@nestjs/common";
import { randomUUID } from "crypto";
import type { DataSource, QueryRunner, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddModelPresetsAndRbac1790000000425 } from "../../../migrations/1790000000425-AddModelPresetsAndRbac";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { ModelPresetVersion } from "../entities/model-preset-version.entity";
import { ModelPreset } from "../entities/model-preset.entity";
import {
  evaluateModelPresetAccess,
  normalizeModelPresetSlug,
} from "../model-preset-access.util";
import { ModelPresetsService } from "../model-presets.service";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@corp.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const FINANCE_USER: AuthUser = {
  id: 42,
  username: "alice.fin",
  email: "alice@corp.local",
  role: UserRole.USER,
  isActive: true,
};

const SRE_USER: AuthUser = {
  id: 99,
  username: "bob.sre",
  email: "bob@corp.local",
  role: UserRole.USER,
  isActive: true,
};

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const FINANCE_PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const SRE_GROUP_UUID = "22222222-2222-4222-8222-222222222222";
const KB_DOC_ID = "33333333-3333-4333-8333-333333333333";
const GUARDRAIL_ID = "44444444-4444-4444-8444-444444444444";

function createInMemoryHarness() {
  const presets = new Map<string, ModelPreset>();
  const versions: ModelPresetVersion[] = [];
  const auditLogs: AuditLogPayload[] = [];

  const presetRepo = {
    create(partial: Partial<ModelPreset>): ModelPreset {
      const now = new Date();
      return {
        id: partial.id ?? randomUUID(),
        slug: partial.slug ?? "",
        displayName: partial.displayName ?? "",
        description: partial.description ?? null,
        baseModelRef: partial.baseModelRef ?? "",
        paramsJson: partial.paramsJson ?? {},
        systemPromptPrefix: partial.systemPromptPrefix ?? null,
        boundKbDocIds: partial.boundKbDocIds ?? [],
        guardrailProfileId: partial.guardrailProfileId ?? null,
        accessGrantsJson: partial.accessGrantsJson ?? { publicToOrg: false },
        enabled: partial.enabled ?? true,
        version: partial.version ?? 1,
        createdByUserId: partial.createdByUserId ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    async save(entity: ModelPreset): Promise<ModelPreset> {
      const copy: ModelPreset = {
        ...entity,
        updatedAt: new Date(),
      };
      presets.set(copy.id, copy);
      return copy;
    },
    async findOne(opts: {
      where: Partial<ModelPreset>;
    }): Promise<ModelPreset | null> {
      for (const row of presets.values()) {
        const matches = Object.entries(opts.where).every(
          ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
        );
        if (matches) return { ...row };
      }
      return null;
    },
    async update(
      criteria: { id: string },
      patch: Partial<ModelPreset>,
    ): Promise<{ affected: number }> {
      const existing = presets.get(criteria.id);
      if (!existing) return { affected: 0 };
      presets.set(criteria.id, {
        ...existing,
        ...patch,
        updatedAt: new Date(),
      });
      return { affected: 1 };
    },
    async delete(criteria: { id: string }): Promise<{ affected: number }> {
      return { affected: presets.delete(criteria.id) ? 1 : 0 };
    },
    createQueryBuilder() {
      let enabledFilter: boolean | undefined;
      let searchNeedle: string | undefined;
      let idFilter: string | undefined;
      let skipVal = 0;
      let takeVal = Number.POSITIVE_INFINITY;

      const filterRows = () => {
        let list = Array.from(presets.values()).map((r) => ({ ...r }));
        if (idFilter !== undefined) {
          list = list.filter((r) => r.id === idFilter);
        }
        if (enabledFilter !== undefined) {
          list = list.filter((r) => r.enabled === enabledFilter);
        }
        if (searchNeedle) {
          const needle = searchNeedle.toLowerCase();
          list = list.filter(
            (r) =>
              r.slug.toLowerCase().includes(needle) ||
              r.displayName.toLowerCase().includes(needle) ||
              (r.description ?? "").toLowerCase().includes(needle) ||
              r.baseModelRef.toLowerCase().includes(needle),
          );
        }
        list.sort(
          (a, b) =>
            b.updatedAt.getTime() - a.updatedAt.getTime() ||
            a.slug.localeCompare(b.slug),
        );
        return list;
      };

      const qb = {
        setLock() {
          return qb;
        },
        where(sql: string, params?: Record<string, unknown>) {
          if (sql.includes("preset.enabled") && params?.enabled !== undefined) {
            enabledFilter = Boolean(params.enabled);
          }
          if (sql.includes("preset.id") && typeof params?.id === "string") {
            idFilter = params.id;
          }
          return qb;
        },
        andWhere(sql: string, params?: Record<string, unknown>) {
          if (sql.includes("preset.enabled") && params?.enabled !== undefined) {
            enabledFilter = Boolean(params.enabled);
          }
          if (sql.includes("ILIKE") && typeof params?.pattern === "string") {
            searchNeedle = params.pattern
              .replace(/^%|%$/g, "")
              .replace(/\\([%_\\])/g, "$1");
          }
          return qb;
        },
        orderBy() {
          return qb;
        },
        addOrderBy() {
          return qb;
        },
        skip(n: number) {
          skipVal = n;
          return qb;
        },
        take(n: number) {
          takeVal = n;
          return qb;
        },
        async getOne(): Promise<ModelPreset | null> {
          return filterRows()[0] ?? null;
        },
        async getMany(): Promise<ModelPreset[]> {
          return filterRows();
        },
        async getManyAndCount(): Promise<[ModelPreset[], number]> {
          const all = filterRows();
          return [all.slice(skipVal, skipVal + takeVal), all.length];
        },
      };
      return qb;
    },
  } as unknown as Repository<ModelPreset>;

  const versionRepo = {
    async insert(partial: Partial<ModelPresetVersion>): Promise<void> {
      versions.push({
        id: randomUUID(),
        presetId: partial.presetId!,
        version: partial.version!,
        snapshotJson: structuredClone(partial.snapshotJson!),
        commitMessage: partial.commitMessage ?? null,
        authorUserId: partial.authorUserId ?? null,
        createdAt: new Date(),
      });
    },
    async find(opts: {
      where: { presetId: string };
      order?: { version?: "ASC" | "DESC" };
    }): Promise<ModelPresetVersion[]> {
      return versions
        .filter((v) => v.presetId === opts.where.presetId)
        .sort((a, b) =>
          opts.order?.version === "ASC"
            ? a.version - b.version
            : b.version - a.version,
        )
        .map((v) => ({ ...v }));
    },
    async findOne(opts: {
      where: { presetId: string; version: number };
    }): Promise<ModelPresetVersion | null> {
      const found = versions.find(
        (v) =>
          v.presetId === opts.where.presetId &&
          v.version === opts.where.version,
      );
      return found ? { ...found } : null;
    },
    async delete(criteria: {
      presetId: string;
    }): Promise<{ affected: number }> {
      let removed = 0;
      for (let i = versions.length - 1; i >= 0; i--) {
        if (versions[i].presetId === criteria.presetId) {
          versions.splice(i, 1);
          removed += 1;
        }
      }
      return { affected: removed };
    },
  } as unknown as Repository<ModelPresetVersion>;

  const dataSource = {
    async transaction<T>(
      cb: (em: { getRepository: (entity: unknown) => unknown }) => Promise<T>,
    ): Promise<T> {
      return cb({
        getRepository(entity: unknown) {
          if (entity === ModelPreset) return presetRepo;
          if (entity === ModelPresetVersion) return versionRepo;
          throw new Error(`Unexpected entity ${String(entity)}`);
        },
      });
    },
    async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
      if (sql.includes('FROM "project_members"')) {
        const uid = params[0];
        if (uid === FINANCE_USER.id) {
          return [{ projectId: FINANCE_PROJECT_ID }];
        }
        return [];
      }
      if (sql.includes('FROM "users"')) {
        const uid = params[0];
        if (uid === FINANCE_USER.id) {
          return [
            {
              id: FINANCE_USER.id,
              username: FINANCE_USER.username,
              email: FINANCE_USER.email,
              role: FINANCE_USER.role,
              externalId: "ext-alice",
            },
          ];
        }
        if (uid === SRE_USER.id) {
          return [
            {
              id: SRE_USER.id,
              username: SRE_USER.username,
              email: SRE_USER.email,
              role: SRE_USER.role,
              externalId: "ext-bob",
            },
          ];
        }
        return [];
      }
      if (sql.includes('FROM "scim_groups"')) {
        const tokens = (params[0] as string[]) ?? [];
        if (
          tokens.includes(String(SRE_USER.id)) ||
          tokens.includes("ext-bob")
        ) {
          return [{ id: SRE_GROUP_UUID, externalId: "sre-oncall" }];
        }
        return [];
      }
      return [];
    },
  } as unknown as DataSource;

  const audit = {
    async log(payload: AuditLogPayload): Promise<void> {
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const service = new ModelPresetsService(
    presetRepo,
    versionRepo,
    dataSource,
    audit,
  );

  return { service, presets, versions, auditLogs };
}

describe("ModelPresets access evaluator (deny-wins & RBAC)", () => {
  it("denies disabled presets even for ADMIN and publicToOrg", () => {
    const decision = evaluateModelPresetAccess(
      {
        enabled: false,
        accessGrantsJson: { publicToOrg: true },
      },
      { userId: 1, role: UserRole.ADMIN },
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe("preset_disabled");
    expect(decision.matchedRules).toEqual(["preset:disabled"]);
  });

  it("allows ADMIN on any enabled preset via admin_bypass", () => {
    const decision = evaluateModelPresetAccess(
      {
        enabled: true,
        accessGrantsJson: { publicToOrg: false },
      },
      { userId: 1, role: UserRole.ADMIN },
    );
    expect(decision.allowed).toBe(true);
    expect(decision.reasonCode).toBe("admin_bypass");
  });

  it("enforces deny-wins for denyUserIds and denyRoles over all allow grants & publicToOrg", () => {
    const userDenied = evaluateModelPresetAccess(
      {
        enabled: true,
        accessGrantsJson: {
          publicToOrg: true,
          allowUserIds: ["42"],
          allowProjectIds: [FINANCE_PROJECT_ID],
          allowGroupIds: ["sre-oncall"],
          allowRoles: ["user"],
          denyUserIds: ["42"],
        },
      },
      {
        userId: 42,
        role: UserRole.USER,
        projectIds: [FINANCE_PROJECT_ID],
        scimGroupIds: ["sre-oncall"],
      },
    );
    expect(userDenied.allowed).toBe(false);
    expect(userDenied.reasonCode).toBe("denied_by_user");
    expect(userDenied.matchedRules).toContain("deny:user:42");

    const roleDenied = evaluateModelPresetAccess(
      {
        enabled: true,
        accessGrantsJson: {
          publicToOrg: true,
          allowRoles: ["user"],
          denyRoles: ["user"],
        },
      },
      { userId: 77, role: UserRole.USER },
    );
    expect(roleDenied.allowed).toBe(false);
    expect(roleDenied.reasonCode).toBe("denied_by_role");
    expect(roleDenied.matchedRules).toContain("deny:role:user");
  });

  it("evaluates project, SCIM group, user, role, publicToOrg and default fail-closed deny", () => {
    const byProject = evaluateModelPresetAccess(
      {
        enabled: true,
        accessGrantsJson: { allowProjectIds: [DEFAULT_PROJECT_ID] },
      },
      { userId: 42, role: UserRole.USER, projectIds: [DEFAULT_PROJECT_ID] },
    );
    expect(byProject.allowed).toBe(true);
    expect(byProject.reasonCode).toBe("allowed_by_project");

    const byGroup = evaluateModelPresetAccess(
      {
        enabled: true,
        accessGrantsJson: { allowGroupIds: ["sre-oncall"] },
      },
      { userId: 99, role: UserRole.USER, scimGroupIds: ["sre-oncall"] },
    );
    expect(byGroup.allowed).toBe(true);
    expect(byGroup.reasonCode).toBe("allowed_by_group");

    const defaultDenied = evaluateModelPresetAccess(
      {
        enabled: true,
        accessGrantsJson: {
          publicToOrg: false,
          allowProjectIds: [FINANCE_PROJECT_ID],
        },
      },
      { userId: 99, role: UserRole.USER, projectIds: [DEFAULT_PROJECT_ID] },
    );
    expect(defaultDenied.allowed).toBe(false);
    expect(defaultDenied.reasonCode).toBe("default_deny");
  });

  it("normalizes valid slugs and rejects malformed ones", () => {
    expect(normalizeModelPresetSlug(" Corp-SQL_Auditor.v1 ")).toBe(
      "corp-sql_auditor.v1",
    );
    expect(() => normalizeModelPresetSlug("-bad")).toThrow();
    expect(() => normalizeModelPresetSlug("a")).toThrow();
  });
});

describe("ModelPresetsService CRUD, versioning, restore & access check", () => {
  it("creates v1 snapshot, bumps versions on update, restores historical snapshot as new version, and writes audit logs", async () => {
    const { service, auditLogs } = createInMemoryHarness();

    const created = await service.create(
      {
        slug: "corp-sql-auditor",
        displayName: "Corporate SQL Auditor",
        description: "Read-only SQL compliance reviewer",
        baseModelRef: "onprem/qwen-72b",
        params: {
          temperature: 0.1,
          maxTokens: 4096,
          reasoningEffort: "medium",
          lockedParams: ["temperature"],
        },
        systemPromptPrefix: "Always flag destructive DDL.",
        boundKbDocIds: [KB_DOC_ID],
        guardrailProfileId: GUARDRAIL_ID,
        accessGrants: {
          publicToOrg: false,
          allowProjectIds: [FINANCE_PROJECT_ID],
        },
      },
      ADMIN_USER,
    );

    expect(created.version).toBe(1);
    expect(created.slug).toBe("corp-sql-auditor");
    expect(created.boundKbDocIds).toEqual([KB_DOC_ID]);
    expect(auditLogs.map((a) => a.action)).toEqual(["model_preset.create"]);

    await expect(
      service.create(
        {
          slug: "CORP-SQL-AUDITOR",
          displayName: "Duplicate",
          baseModelRef: "fast",
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);

    const updated = await service.update(
      created.id,
      {
        displayName: "Corporate SQL Auditor v2",
        baseModelRef: "reasoning",
        params: {
          temperature: 0.0,
          maxTokens: 8192,
          reasoningEffort: "high",
          lockedParams: ["temperature", "reasoningEffort"],
        },
        commitMessage: "Upgrade to reasoning tier",
      },
      ADMIN_USER,
    );
    expect(updated.version).toBe(2);
    expect(updated.baseModelRef).toBe("reasoning");

    const history = await service.listVersions(created.id);
    expect(history.currentVersion).toBe(2);
    expect(history.items.map((v) => v.version)).toEqual([2, 1]);
    expect(history.items[1].snapshot.baseModelRef).toBe("onprem/qwen-72b");
    expect(history.items[0].snapshot.baseModelRef).toBe("reasoning");

    const restored = await service.restoreVersion(
      created.id,
      1,
      { commitMessage: "Rollback to on-prem model" },
      ADMIN_USER,
    );
    expect(restored.version).toBe(3);
    expect(restored.baseModelRef).toBe("onprem/qwen-72b");
    expect(restored.displayName).toBe("Corporate SQL Auditor");

    const historyAfterRestore = await service.listVersions(created.id);
    expect(historyAfterRestore.items.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(historyAfterRestore.items[0].commitMessage).toBe(
      "Rollback to on-prem model",
    );

    const deleted = await service.remove(created.id, ADMIN_USER);
    expect(deleted).toEqual({
      deleted: true,
      id: created.id,
      slug: "corp-sql-auditor",
    });
    await expect(service.getById(created.id)).rejects.toThrow(
      NotFoundException,
    );
    expect(auditLogs.map((a) => a.action)).toEqual([
      "model_preset.create",
      "model_preset.update",
      "model_preset.restore",
      "model_preset.delete",
    ]);
  });

  it("filters GET /available by project, SCIM group, publicToOrg, deny-wins and ADMIN visibility", async () => {
    const { service } = createInMemoryHarness();

    await service.create(
      {
        slug: "finance-airgapped",
        displayName: "Finance Airgapped",
        baseModelRef: "onprem/finance-llm",
        accessGrants: { allowProjectIds: [FINANCE_PROJECT_ID] },
      },
      ADMIN_USER,
    );

    const srePreset = await service.create(
      {
        slug: "prod-rca-analyst",
        displayName: "Prod RCA Analyst",
        baseModelRef: "reasoning",
        accessGrants: { allowGroupIds: ["sre-oncall"] },
      },
      ADMIN_USER,
    );

    await service.create(
      {
        slug: "org-helper",
        displayName: "Org Helper",
        baseModelRef: "balanced",
        accessGrants: {
          publicToOrg: true,
          denyUserIds: [String(FINANCE_USER.id)],
        },
      },
      ADMIN_USER,
    );

    await service.create(
      {
        slug: "disabled-preset",
        displayName: "Disabled Preset",
        baseModelRef: "fast",
        enabled: false,
        accessGrants: { publicToOrg: true },
      },
      ADMIN_USER,
    );

    // ADMIN sees all 3 enabled presets (never the disabled one)
    const adminAvail = await service.listAvailable(ADMIN_USER);
    expect(adminAvail.items.map((p) => p.slug).sort()).toEqual([
      "finance-airgapped",
      "org-helper",
      "prod-rca-analyst",
    ]);

    // Finance user sees finance-airgapped (via project_members), denied org-helper (denyUserIds wins!)
    const finAvail = await service.listAvailable(FINANCE_USER);
    expect(finAvail.items.map((p) => p.slug)).toEqual(["finance-airgapped"]);
    expect(finAvail.items[0].accessReasonCode).toBe("allowed_by_project");

    // SRE user sees prod-rca-analyst (via scim_groups) AND org-helper (publicToOrg)
    const sreAvail = await service.listAvailable(SRE_USER);
    expect(sreAvail.items.map((p) => p.slug).sort()).toEqual([
      "org-helper",
      "prod-rca-analyst",
    ]);

    // Admin dry-run check-access automatically resolves directory memberships for real user IDs
    const sreCheck = await service.checkAccess(srePreset.id, {
      userId: String(SRE_USER.id),
    });
    expect(sreCheck.resolvedFromDirectory).toBe(true);
    expect(sreCheck.allowed).toBe(true);
    expect(sreCheck.reasonCode).toBe("allowed_by_group");
    expect(sreCheck.matchedRules).toContain("allow:group:sre-oncall");

    const finCheck = await service.checkAccess(srePreset.id, {
      userId: String(FINANCE_USER.id),
    });
    expect(finCheck.resolvedFromDirectory).toBe(true);
    expect(finCheck.allowed).toBe(false);
    expect(finCheck.reasonCode).toBe("default_deny");
  });
});

describe("AddModelPresetsAndRbac1790000000425 migration symmetry", () => {
  it("drops every created index before dropping tables in reverse order", async () => {
    const migration = new AddModelPresetsAndRbac1790000000425();
    const upQueries: string[] = [];
    const downQueries: string[] = [];

    const upRunner = {
      query: async (sql: string) => {
        upQueries.push(sql);
      },
    } as unknown as QueryRunner;
    const downRunner = {
      query: async (sql: string) => {
        downQueries.push(sql);
      },
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const createdIndexes = upQueries
      .map(
        (q) =>
          q.match(
            /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/i,
          )?.[1],
      )
      .filter((v): v is string => Boolean(v));
    const droppedIndexes = downQueries
      .map((q) => q.match(/DROP\s+INDEX\s+IF\s+EXISTS\s+"([^"]+)"/i)?.[1])
      .filter((v): v is string => Boolean(v));

    expect(createdIndexes.length).toBe(5);
    expect(droppedIndexes.sort()).toEqual([...createdIndexes].sort());

    const dropVersionsIdx = downQueries.findIndex((q) =>
      q.includes('DROP TABLE IF EXISTS "model_preset_versions"'),
    );
    const dropPresetsIdx = downQueries.findIndex((q) =>
      q.includes('DROP TABLE IF EXISTS "model_presets"'),
    );
    expect(dropVersionsIdx).toBeGreaterThan(-1);
    expect(dropPresetsIdx).toBeGreaterThan(dropVersionsIdx);
  });
});
