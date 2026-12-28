// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1307 > 900、createHarness@L179 函数体 364 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "node:crypto";
import {
  getMetadataArgsStorage,
  type DataSource,
  type FindOptionsWhere,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddRunbookTemplatesAndPacks1790000000439 } from "../../../migrations/1790000000439-AddRunbookTemplatesAndPacks";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { Capability } from "../../capability/entities/capability.entity";
import type { ProjectRole } from "../../project/entities/project-member.entity";
import { Sop } from "../../sop/entities/sop.entity";
import { validateFrontMatter } from "../../sop/sop-frontmatter";
import { UserRole } from "../../users/entities/user.entity";
import { BUNDLED_RUNBOOK_PACKS } from "../bundled-runbook-packs";
import {
  CreateCustomRunbookPackDto,
  InstallRunbookPackDto,
  ListRunbookPackInstallsQueryDto,
  ListRunbookPacksQueryDto,
  PreflightRunbookPackDto,
} from "../dto/runbook-packs.dto";
import { CustomRunbookPack } from "../entities/custom-runbook-pack.entity";
import { RunbookPackInstall } from "../entities/runbook-pack-install.entity";
import {
  ACF_RUNBOOK_PACK_SCHEMA,
  computePackManifestSha256,
  normalizeAndValidatePackManifest,
  resolvePackParameters,
  verifyPackManifestDigest,
  type RunbookPackManifest,
} from "../runbook-pack-manifest.util";
import { RunbookPacksController } from "../runbook-packs.controller";
import { RunbookPacksService } from "../runbook-packs.service";

const ADMIN_USER: AuthUser = {
  id: 101,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 202,
  username: "ops-user",
  email: "ops-user@example.com",
  role: UserRole.USER,
  isActive: true,
};

const PROJECT_A_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_B_ID = "22222222-2222-4222-8222-222222222222";

function makeValidCustomManifest(
  overrides: Partial<RunbookPackManifest> = {},
): RunbookPackManifest {
  return {
    schema: ACF_RUNBOOK_PACK_SCHEMA,
    slug: "org-cache-warmup-kit",
    version: "1.2.0",
    name: "Org Cache Warmup Kit",
    category: "platform",
    description:
      "Pre-warms read-only CDN/Redis edge caches before traffic spikes.",
    tags: ["cache", "edge", "platform"],
    requiredCapabilities: ["http"],
    declaredSurface: {
      tools: ["http.get_readonly", "cache.inspect_readonly"],
      egressHosts: ["cdn.internal.example.com"],
      envKeys: ["CDN_API_TOKEN"],
      dangerousFlags: [],
    },
    parameters: [
      {
        key: "region",
        label: "Target Region",
        description: "Edge POP region code.",
        type: "string",
        required: true,
        defaultValue: "us-east-1",
      },
    ],
    roleSpecs: [
      {
        roleKey: "cache-ops-watcher",
        title: "Cache Warmup Specialist",
        department: "Platform Engineering",
        grade: "L2",
        summary: "Validates cache hit ratios prior to major launches.",
        personaPrompt:
          "Inspect cache hit ratios and prepare read-only warmup reports.",
        requiredCapabilities: ["http"],
        approvalGateRequired: true,
        defaultPermissionProfile: "read_only",
      },
    ],
    triggerTemplates: [
      {
        key: "pre-launch-cron",
        name: "Pre-Launch Warmup Check Cron",
        kind: "cron_schedule",
        initialEnabled: false,
        source: "scheduler",
        cronExpression: "11 6 * * *",
        timezone: "UTC",
        filterSummary: "Checks edge hit ratios for {{region}}.",
        configTemplate: { region: "{{region}}" },
      },
    ],
    sopTemplates: [
      {
        slug: "org-cache-warmup-check",
        title: "Cache Warmup Check ({{region}})",
        summary: "Verify cache warmness in {{region}}.",
        initialStatus: "draft",
        frontMatter: {
          capabilities: ["http"],
          acceptance: [{ kind: "command", run: "test -s cache-report.md" }],
          constraints: { maxDurationSec: 600 },
        },
        bodyMarkdown:
          "# Cache Warmup — {{region}}\nVerify edge cache hit rate.",
      },
    ],
    ...overrides,
  };
}

function extractInList(cond: unknown): string[] {
  if (Array.isArray(cond)) return cond.map(String);
  if (
    cond &&
    typeof cond === "object" &&
    "_value" in (cond as Record<string, unknown>) &&
    Array.isArray((cond as { _value: unknown[] })._value)
  ) {
    return (cond as { _value: unknown[] })._value.map(String);
  }
  if (typeof cond === "string") return [cond];
  return [];
}

function createHarness(options?: {
  existingSops?: Array<Pick<Sop, "slug" | "title" | "status">>;
  enabledCapabilities?: string[];
  omitSopRepo?: boolean;
  sopTableMissing?: boolean;
  auditThrows?: boolean;
  failSopSaveOnSlug?: string;
  omitDataSource?: boolean;
  projectMemberships?: Array<{
    projectId: string;
    userId: number;
    role: ProjectRole;
  }>;
}) {
  const installStore: RunbookPackInstall[] = [];
  const customPackStore = new Map<string, CustomRunbookPack>();
  const sopStore = new Map<string, Sop>();
  const auditLogs: AuditLogPayload[] = [];
  const projectMemberships = [...(options?.projectMemberships ?? [])];

  for (const seed of options?.existingSops ?? []) {
    const now = new Date();
    sopStore.set(seed.slug, {
      id: randomUUID(),
      slug: seed.slug,
      title: seed.title,
      currentVersion: seed.status === "published" ? "1.0.0" : null,
      status: seed.status,
      applicationId: null,
      frontMatterJson: null,
      bodyMarkdown: "",
      createdBy: "user:1",
      convertKey: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  const installRepoSave = jest.fn(async (entity: RunbookPackInstall) => {
    const now = new Date();
    const saved: RunbookPackInstall = {
      ...entity,
      id: entity.id || randomUUID(),
      installedAt: entity.installedAt ?? now,
      createdAt: entity.createdAt ?? now,
    };
    installStore.push(saved);
    return { ...saved };
  });

  const installRepo = {
    create(partial: Partial<RunbookPackInstall>): RunbookPackInstall {
      return {
        id: partial.id ?? "",
        packSlug: partial.packSlug ?? "",
        packVersion: partial.packVersion ?? "1.0.0",
        projectId: partial.projectId ?? null,
        manifestSha256: partial.manifestSha256 ?? "",
        status: partial.status ?? "installed",
        createdResources: partial.createdResources ?? {
          sopPersistenceMode: "persisted",
          allDraftOrDisabled: true,
          sops: [],
          roleSpecs: [],
          triggerTemplates: [],
          warnings: [],
        },
        installedBy: partial.installedBy ?? null,
        installedAt: partial.installedAt ?? new Date(),
        createdAt: partial.createdAt ?? new Date(),
      };
    },
    save: installRepoSave,
    async find(opts?: { where?: { status?: string } }) {
      const status = opts?.where?.status;
      return installStore.filter((row) => !status || row.status === status);
    },
    async findAndCount(opts?: {
      where?:
        | FindOptionsWhere<RunbookPackInstall>
        | FindOptionsWhere<RunbookPackInstall>[];
      take?: number;
    }): Promise<[RunbookPackInstall[], number]> {
      const clauses = Array.isArray(opts?.where)
        ? opts.where
        : opts?.where
          ? [opts.where]
          : [{}];
      const matchesClause = (
        row: RunbookPackInstall,
        clause: FindOptionsWhere<RunbookPackInstall>,
      ): boolean => {
        const w = clause as Record<string, unknown>;
        if (w.packSlug !== undefined && row.packSlug !== w.packSlug) {
          return false;
        }
        if (w.status !== undefined && row.status !== w.status) {
          return false;
        }
        if (w.installedBy !== undefined && row.installedBy !== w.installedBy) {
          return false;
        }
        if (w.projectId !== undefined) {
          if (typeof w.projectId === "string") {
            if (row.projectId !== w.projectId) return false;
          } else {
            const allowed = extractInList(w.projectId);
            if (!row.projectId || !allowed.includes(row.projectId))
              return false;
          }
        }
        return true;
      };
      const filtered = installStore
        .filter((r) => clauses.some((c) => matchesClause(r, c)))
        .sort((a, b) => b.installedAt.getTime() - a.installedAt.getTime());
      const limited =
        typeof opts?.take === "number"
          ? filtered.slice(0, opts.take)
          : filtered;
      return [limited, filtered.length];
    },
    createQueryBuilder() {
      let params: { status?: string; recentSince?: Date } = {};
      const qb = {
        select() {
          return qb;
        },
        addSelect() {
          return qb;
        },
        where(_sql: string, p: { status?: string; recentSince?: Date }) {
          params = p;
          return qb;
        },
        groupBy() {
          return qb;
        },
        async getRawMany() {
          const grouped = new Map<
            string,
            {
              packSlug: string;
              installCount: number;
              recentInstallCount: number;
              lastInstalledAt: Date | null;
            }
          >();
          const recentMs = params.recentSince?.getTime() ?? 0;
          for (const row of installStore) {
            if (params.status && row.status !== params.status) continue;
            const cur = grouped.get(row.packSlug) ?? {
              packSlug: row.packSlug,
              installCount: 0,
              recentInstallCount: 0,
              lastInstalledAt: null,
            };
            cur.installCount += 1;
            if (row.installedAt.getTime() >= recentMs) {
              cur.recentInstallCount += 1;
            }
            if (
              !cur.lastInstalledAt ||
              row.installedAt.getTime() > cur.lastInstalledAt.getTime()
            ) {
              cur.lastInstalledAt = row.installedAt;
            }
            grouped.set(row.packSlug, cur);
          }
          return Array.from(grouped.values());
        },
      };
      return qb;
    },
  } as unknown as Repository<RunbookPackInstall>;

  const customPackRepoSave = jest.fn(async (entity: CustomRunbookPack) => {
    const now = new Date();
    const saved: CustomRunbookPack = {
      ...entity,
      id: entity.id || randomUUID(),
      createdAt: entity.createdAt ?? now,
      updatedAt: now,
    };
    customPackStore.set(saved.slug, saved);
    return { ...saved };
  });

  const customPackRepo = {
    create(partial: Partial<CustomRunbookPack>): CustomRunbookPack {
      const now = new Date();
      return {
        id: partial.id ?? "",
        slug: partial.slug ?? "",
        name: partial.name ?? "",
        category: partial.category ?? "custom",
        version: partial.version ?? "1.0.0",
        description: partial.description ?? "",
        manifestJson: partial.manifestJson as RunbookPackManifest,
        manifestSha256: partial.manifestSha256 ?? "",
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    save: customPackRepoSave,
    async find() {
      return Array.from(customPackStore.values()).sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
      );
    },
    async findOne(opts: { where: { slug: string } }) {
      return customPackStore.get(opts.where.slug) ?? null;
    },
  } as unknown as Repository<CustomRunbookPack>;

  const sopRepoSave = jest.fn(async (entity: Sop) => {
    if (
      options?.failSopSaveOnSlug &&
      entity.slug === options.failSopSaveOnSlug
    ) {
      throw new Error(`Simulated DB write failure on "${entity.slug}"`);
    }
    if (sopStore.has(entity.slug)) {
      const err = new Error("duplicate key") as Error & { code: string };
      err.code = "23505";
      throw err;
    }
    const now = new Date();
    const saved: Sop = {
      ...entity,
      id: entity.id || randomUUID(),
      createdAt: entity.createdAt ?? now,
      updatedAt: now,
    };
    sopStore.set(saved.slug, saved);
    return { ...saved };
  });

  const sopRepo = options?.omitSopRepo
    ? null
    : ({
        create(partial: Partial<Sop>): Sop {
          const now = new Date();
          return {
            id: partial.id ?? "",
            slug: partial.slug ?? "",
            title: partial.title ?? "",
            currentVersion: partial.currentVersion ?? null,
            status: partial.status ?? "draft",
            applicationId: partial.applicationId ?? null,
            frontMatterJson: partial.frontMatterJson ?? null,
            bodyMarkdown: partial.bodyMarkdown ?? null,
            createdBy: partial.createdBy ?? "user:1",
            convertKey: partial.convertKey ?? null,
            createdAt: partial.createdAt ?? now,
            updatedAt: partial.updatedAt ?? now,
          };
        },
        save: sopRepoSave,
        async find(opts?: { where?: { slug?: unknown } }) {
          if (options?.sopTableMissing) {
            const err = new Error('relation "sops" does not exist') as Error & {
              code: string;
            };
            err.code = "42P01";
            throw err;
          }
          const slugs = extractInList(opts?.where?.slug);
          return slugs
            .map((s) => sopStore.get(s))
            .filter((row): row is Sop => Boolean(row));
        },
        async findOne(opts: { where: { slug: string } }) {
          if (options?.sopTableMissing) {
            const err = new Error('relation "sops" does not exist') as Error & {
              code: string;
            };
            err.code = "42P01";
            throw err;
          }
          return sopStore.get(opts.where.slug) ?? null;
        },
      } as unknown as Repository<Sop>);

  const enabledCaps = new Set(
    options?.enabledCapabilities ?? ["http", "filesystem", "browser", "gui"],
  );
  const capabilityRepo = {
    async find(opts?: { where?: { key?: unknown; enabled?: boolean } }) {
      const keys = extractInList(opts?.where?.key);
      return keys
        .filter((k) => enabledCaps.has(k))
        .map((key) => ({ key, enabled: true }) as Capability);
    },
  } as unknown as Repository<Capability>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (options?.auditThrows) {
        throw new Error("audit unavailable");
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const dataSource = options?.omitDataSource
    ? null
    : ({
        transaction: jest.fn(
          async <T>(
            cb: (manager: {
              getRepository: (target: unknown) => unknown;
            }) => Promise<T>,
          ): Promise<T> => {
            const sopSnapshot = new Map<string, Sop>(
              Array.from(sopStore.entries()).map(([k, v]) => [k, { ...v }]),
            );
            const installSnapshot = installStore.map((row) => ({ ...row }));
            const manager = {
              getRepository(target: unknown) {
                if (target === RunbookPackInstall) return installRepo;
                if (target === Sop) return sopRepo;
                if (target === CustomRunbookPack) return customPackRepo;
                throw new Error(
                  `Unexpected repository target in mock transaction`,
                );
              },
            };
            try {
              return await cb(manager);
            } catch (err) {
              sopStore.clear();
              for (const [k, v] of sopSnapshot.entries()) {
                sopStore.set(k, v);
              }
              installStore.length = 0;
              installStore.push(...installSnapshot);
              throw err;
            }
          },
        ),
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM "project_members"')) {
            const userId = params[0];
            return projectMemberships
              .filter((m) => m.userId === userId)
              .map((m) => ({ projectId: m.projectId, role: m.role }));
          }
          return [];
        }),
      } as unknown as DataSource);

  const service = new RunbookPacksService(
    installRepo,
    customPackRepo,
    audit,
    sopRepo,
    capabilityRepo,
    dataSource,
  );

  return {
    service,
    installStore,
    customPackStore,
    sopStore,
    auditLogs,
    audit,
    dataSource,
    spies: {
      installRepoSave,
      customPackRepoSave,
      sopRepoSave,
    },
  };
}

describe("AddRunbookTemplatesAndPacks1790000000439 — Migration Symmetry & Entity Hygiene", () => {
  it("runs symmetric up()/down() DDL with integer user IDs, timestamptz, and zero entity @Index/@Unique", async () => {
    const migration = new AddRunbookTemplatesAndPacks1790000000439();
    const upSqls: string[] = [];
    const downSqls: string[] = [];

    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upSqls.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downSqls.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const joinedUp = upSqls.join("\n");
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "runbook_pack_installs"',
    );
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "custom_runbook_packs"',
    );
    expect(joinedUp).toContain('"installed_by" integer NULL');
    expect(joinedUp).toContain('"created_by" integer NULL');
    expect(joinedUp).not.toMatch(/"installed_by"\s+uuid/i);
    expect(joinedUp).not.toMatch(/"created_by"\s+uuid/i);
    expect(joinedUp).toContain("timestamptz");
    expect(joinedUp).toContain("('installed', 'rolled_back', 'failed')");
    expect(joinedUp).toContain('char_length("manifest_sha256") = 64');
    expect(joinedUp).not.toContain("CONCURRENTLY");

    const createdIndexes = upSqls
      .map(
        (s) =>
          /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/i.exec(
            s,
          )?.[1],
      )
      .filter((v): v is string => Boolean(v));
    const droppedIndexes = downSqls
      .map((s) => /DROP\s+INDEX\s+IF\s+EXISTS\s+"([^"]+)"/i.exec(s)?.[1])
      .filter((v): v is string => Boolean(v));

    expect(createdIndexes).toHaveLength(7);
    expect(createdIndexes).toContain("uq_custom_runbook_packs_slug");
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());

    const createdTables = upSqls
      .map(
        (s) => /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/i.exec(s)?.[1],
      )
      .filter((v): v is string => Boolean(v));
    const droppedTables = downSqls
      .map((s) => /DROP\s+TABLE\s+IF\s+EXISTS\s+"([^"]+)"/i.exec(s)?.[1])
      .filter((v): v is string => Boolean(v));

    expect(createdTables).toEqual([
      "runbook_pack_installs",
      "custom_runbook_packs",
    ]);
    expect(droppedTables).toEqual([...createdTables].reverse());

    const storage = getMetadataArgsStorage();
    const entityTargets = new Set<unknown>([
      RunbookPackInstall,
      CustomRunbookPack,
    ]);
    const entityIndexes = storage.indices.filter((i) =>
      entityTargets.has(i.target),
    );
    const entityUniques = storage.uniques.filter((u) =>
      entityTargets.has(u.target),
    );
    expect(entityIndexes).toEqual([]);
    expect(entityUniques).toEqual([]);
  });
});

describe("BUNDLED_RUNBOOK_PACKS — Integrity, SHA-256 Determinism & Safe-By-Default", () => {
  it("ships exactly 4 verified enterprise automation packs with valid SopFrontMatter and safe defaults", () => {
    expect(BUNDLED_RUNBOOK_PACKS.map((p) => p.manifest.slug)).toEqual([
      "sre-incident-triage-kit",
      "release-canary-gate-kit",
      "db-ops-hygiene-kit",
      "security-drift-audit-kit",
    ]);

    for (const pack of BUNDLED_RUNBOOK_PACKS) {
      expect(pack.manifest.schema).toBe(ACF_RUNBOOK_PACK_SCHEMA);
      expect(pack.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(verifyPackManifestDigest(pack.manifest, pack.manifestSha256)).toBe(
        true,
      );
      expect(pack.manifest.declaredSurface.dangerousFlags).toEqual([]);
      expect(pack.manifest.roleSpecs.length).toBeGreaterThanOrEqual(1);
      expect(pack.manifest.triggerTemplates.length).toBeGreaterThanOrEqual(1);
      expect(pack.manifest.sopTemplates.length).toBeGreaterThanOrEqual(1);

      for (const trigger of pack.manifest.triggerTemplates) {
        expect(trigger.initialEnabled).toBe(false);
      }

      for (const sopTpl of pack.manifest.sopTemplates) {
        expect(sopTpl.initialStatus).toBe("draft");
        // Verify bundled SOP frontMatter conforms to AutoCodeFlow strict SOP schema
        expect(() =>
          validateFrontMatter(sopTpl.frontMatter, { strict: true }),
        ).not.toThrow();
      }
    }

    // Canonical SHA-256 determinism regardless of key insertion order
    const first = BUNDLED_RUNBOOK_PACKS[0];
    const reordered: RunbookPackManifest = {
      sopTemplates: first.manifest.sopTemplates,
      triggerTemplates: first.manifest.triggerTemplates,
      roleSpecs: first.manifest.roleSpecs,
      parameters: first.manifest.parameters,
      declaredSurface: first.manifest.declaredSurface,
      requiredCapabilities: first.manifest.requiredCapabilities,
      tags: first.manifest.tags,
      description: first.manifest.description,
      category: first.manifest.category,
      name: first.manifest.name,
      version: first.manifest.version,
      slug: first.manifest.slug,
      schema: first.manifest.schema,
    };
    expect(computePackManifestSha256(reordered)).toBe(first.manifestSha256);
  });
});

describe("RunbookPacksService — Custom Pack Registration & Manifest Security", () => {
  it("registers a valid signed acf-runbook-pack/1 custom pack and audits runbook_pack.custom_create", async () => {
    const { service, auditLogs } = createHarness();
    const manifest = makeValidCustomManifest();
    const { manifestSha256 } = normalizeAndValidatePackManifest(manifest);

    const created = await service.createCustomPack(
      {
        manifest: manifest as unknown as Record<string, unknown>,
        expectedManifestSha256: manifestSha256,
      },
      ADMIN_USER,
    );

    expect(created.slug).toBe("org-cache-warmup-kit");
    expect(created.source).toBe("custom");
    expect(created.isCustom).toBe(true);
    expect(created.verified).toBe(true);
    expect(created.manifestSha256).toBe(manifestSha256);
    expect(created.createdBy).toBe(ADMIN_USER.id);

    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: "runbook_pack.custom_create",
      resource: "custom_runbook_pack",
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
    });

    // Listing merges built-in + custom and filters accurately
    const allList = await service.listPacks();
    expect(allList.total).toBe(5);
    const filtered = await service.listPacks({
      category: "platform",
      search: "warmup",
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0].slug).toBe("org-cache-warmup-kit");
  });

  it("rejects prototype pollution keys, unsafe initial states, bad schema, SHA mismatch, and slug collisions", async () => {
    const { service } = createHarness();

    // JSON-parsed __proto__ key at nested path
    const pollutedPayload = JSON.parse(
      JSON.stringify(makeValidCustomManifest()).replace(
        '"configTemplate":{"region":"{{region}}"}',
        '"configTemplate":{"__proto__":{"polluted":true}}',
      ),
    ) as Record<string, unknown>;

    await expect(
      service.createCustomPack({ manifest: pollutedPayload }, ADMIN_USER),
    ).rejects.toThrow(BadRequestException);

    // constructor key at root
    const constructorPayload = {
      ...makeValidCustomManifest(),
      constructor: { prototype: {} },
    } as unknown as Record<string, unknown>;
    await expect(
      service.createCustomPack({ manifest: constructorPayload }, ADMIN_USER),
    ).rejects.toThrow(BadRequestException);

    // Wrong schema version
    await expect(
      service.createCustomPack(
        {
          manifest: {
            ...makeValidCustomManifest(),
            schema: "acf-runbook-pack/999",
          } as unknown as Record<string, unknown>,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Unsafe auto-published SOP rejected
    const autoPublish = makeValidCustomManifest();
    await expect(
      service.createCustomPack(
        {
          manifest: {
            ...autoPublish,
            sopTemplates: [
              { ...autoPublish.sopTemplates[0], initialStatus: "published" },
            ],
          } as unknown as Record<string, unknown>,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Unsafe auto-enabled trigger rejected
    const autoTrigger = makeValidCustomManifest();
    await expect(
      service.createCustomPack(
        {
          manifest: {
            ...autoTrigger,
            triggerTemplates: [
              { ...autoTrigger.triggerTemplates[0], initialEnabled: true },
            ],
          } as unknown as Record<string, unknown>,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Digest mismatch rejected
    await expect(
      service.createCustomPack(
        {
          manifest: makeValidCustomManifest() as unknown as Record<
            string,
            unknown
          >,
          expectedManifestSha256: "a".repeat(64),
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Reserved built-in slug collision rejected with 409
    await expect(
      service.createCustomPack(
        {
          manifest: makeValidCustomManifest({
            slug: "sre-incident-triage-kit",
          }) as unknown as Record<string, unknown>,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);

    // Duplicate custom pack slug rejected with 409
    await service.createCustomPack(
      {
        manifest: makeValidCustomManifest() as unknown as Record<
          string,
          unknown
        >,
      },
      ADMIN_USER,
    );
    await expect(
      service.createCustomPack(
        {
          manifest: makeValidCustomManifest() as unknown as Record<
            string,
            unknown
          >,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);
  });
});

describe("RunbookPacksService — Preflight Dry-Run (Zero DB Writes, Capabilities, Surface & Collisions)", () => {
  it("previews compatibility, missing capabilities, env keys, dangerousFlags, and SOP collisions with ZERO DB writes", async () => {
    const { service, spies } = createHarness({
      existingSops: [
        {
          slug: "sre-incident-alert-triage",
          title: "Existing SRE Triage",
          status: "published",
        },
      ],
      enabledCapabilities: ["http"], // missing "filesystem"
    });

    const preflight = await service.preflightPack("sre-incident-triage-kit", {
      projectId: PROJECT_A_ID,
      params: { serviceName: "orders-api" },
      availableEnvKeys: ["PROMETHEUS_BASE_URL"],
    });

    expect(preflight.dryRunOnly).toBe(true);
    expect(preflight.zeroDbWrites).toBe(true);
    expect(preflight.manifestVerified).toBe(true);
    expect(preflight.missingCapabilities).toEqual(["filesystem"]);
    expect(preflight.envCheckMode).toBe("caller_declared");
    expect(preflight.missingEnvKeys).toEqual(["ALERTMANAGER_WEBHOOK_SECRET"]);
    expect(preflight.sopSlugCollisions).toEqual(["sre-incident-alert-triage"]);
    expect(preflight.compatible).toBe(false);
    expect(preflight.canInstall).toBe(false);
    expect(preflight.requiresRiskAck).toBe(false);
    expect(preflight.plannedSops[0]).toMatchObject({
      templateSlug: "sre-incident-alert-triage",
      targetSlug: "sre-incident-alert-triage",
      initialStatus: "draft",
      collides: true,
    });
    expect(preflight.plannedTriggerTemplates[0]).toMatchObject({
      initialEnabled: false,
      status: "disabled",
    });

    // Adding slugPrefix clears collision cleanly
    const prefixed = await service.preflightPack("sre-incident-triage-kit", {
      slugPrefix: "team-a",
      availableCapabilities: ["filesystem"],
      availableEnvKeys: ["ALERTMANAGER_WEBHOOK_SECRET", "PROMETHEUS_BASE_URL"],
    });
    expect(preflight.zeroDbWrites).toBe(true);
    expect(prefixed.sopSlugCollisions).toEqual([]);
    expect(prefixed.missingCapabilities).toEqual([]);
    expect(prefixed.missingEnvKeys).toEqual([]);
    expect(prefixed.compatible).toBe(true);
    expect(prefixed.canInstall).toBe(true);
    expect(prefixed.plannedSops[0].targetSlug).toBe(
      "team-a-sre-incident-alert-triage",
    );

    // Strictly ZERO writes occurred across all repositories and audit log
    expect(spies.installRepoSave).not.toHaveBeenCalled();
    expect(spies.customPackRepoSave).not.toHaveBeenCalled();
    expect(spies.sopRepoSave).not.toHaveBeenCalled();
  });

  it("flags dangerousFlags and wildcard egress on custom packs with requiresRiskAck=true", async () => {
    const { service } = createHarness();
    const risky = makeValidCustomManifest({
      slug: "org-privileged-diag-kit",
      declaredSurface: {
        tools: ["shell.exec", "http.get"],
        egressHosts: ["*.internal.example.com"],
        envKeys: ["ADMIN_*"],
        dangerousFlags: ["allowExec", "hostNetwork"],
      },
    });
    await service.createCustomPack(
      { manifest: risky as unknown as Record<string, unknown> },
      ADMIN_USER,
    );

    const preflight = await service.preflightPack("org-privileged-diag-kit");
    expect(preflight.riskLevel).toBe("high");
    expect(preflight.requiresRiskAck).toBe(true);
    expect(preflight.declaredSurface.dangerousFlags).toEqual([
      "allowExec",
      "hostNetwork",
    ]);
    expect(preflight.surfaceWarnings.length).toBeGreaterThanOrEqual(3);

    await expect(service.preflightPack("nonexistent-pack")).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe("RunbookPacksService — Safe-By-Default Installer & Install History", () => {
  it("installs draft SOPs, keeps triggers disabled, records install history with integer userId, and audits runbook_pack.install", async () => {
    const { service, sopStore, installStore, auditLogs } = createHarness();

    const result = await service.installPack(
      "release-canary-gate-kit",
      {
        projectId: PROJECT_A_ID,
        params: {
          repoSlug: "acme/payments-service",
          canaryWeightPercent: 15,
          maxErrorRatePct: 0.25,
        },
      },
      ADMIN_USER,
    );

    expect(result.status).toBe("installed");
    expect(result.allDraftOrDisabled).toBe(true);
    expect(result.sopPersistenceMode).toBe("persisted");
    expect(result.projectId).toBe(PROJECT_A_ID);
    expect(result.installedBy).toBe(ADMIN_USER.id);
    expect(result.createdResources.sops).toHaveLength(1);
    expect(result.createdResources.sops[0]).toMatchObject({
      slug: "release-pre-deploy-canary-gate",
      status: "draft",
      action: "created",
    });
    expect(result.createdResources.sops[0].id).toBeTruthy();
    expect(
      result.createdResources.triggerTemplates.every(
        (t) => t.enabled === false && t.status === "disabled",
      ),
    ).toBe(true);
    expect(
      result.createdResources.roleSpecs.every((r) => r.status === "draft"),
    ).toBe(true);

    // Verify real Sop row inserted in draft state with parameterized markdown
    const createdSop = sopStore.get("release-pre-deploy-canary-gate");
    expect(createdSop).toBeDefined();
    expect(createdSop?.status).toBe("draft");
    expect(createdSop?.currentVersion).toBeNull();
    expect(createdSop?.createdBy).toBe(`user:${ADMIN_USER.id}`);
    expect(createdSop?.bodyMarkdown).toContain("acme/payments-service");
    expect(createdSop?.bodyMarkdown).toContain("15% Traffic");
    expect(createdSop?.bodyMarkdown).toContain("0.25%");

    // Verify install history persisted and reflected in listPacks install counts
    expect(installStore).toHaveLength(1);
    const history = await service.listInstalls(
      {
        packSlug: "release-canary-gate-kit",
        projectId: PROJECT_A_ID,
      },
      ADMIN_USER,
    );
    expect(history.total).toBe(1);
    expect(history.items[0].id).toBe(result.installId);
    expect(history.items[0].installedBy).toBe(ADMIN_USER.id);

    const listed = await service.listPacks({ search: "canary" });
    expect(listed.items[0].installCount).toBe(1);
    expect(listed.items[0].recentInstallCount).toBe(1);
    expect(listed.items[0].lastInstalledAt).toBeTruthy();

    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: "runbook_pack.install",
      resource: "runbook_pack_install",
      resourceId: result.installId,
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
    });
  });

  it("enforces collision strategies (fail, suffix, skip) and risk acknowledgment gate", async () => {
    const { service, sopStore, customPackStore } = createHarness({
      existingSops: [
        {
          slug: "db-slow-query-vacuum-hygiene",
          title: "Existing DB SOP",
          status: "published",
        },
        {
          slug: "db-slow-query-vacuum-hygiene-2",
          title: "Existing DB SOP 2",
          status: "draft",
        },
      ],
    });

    // Default fail strategy rejects collision with 409
    await expect(
      service.installPack("db-ops-hygiene-kit", {}, ADMIN_USER),
    ).rejects.toThrow(ConflictException);

    // Suffix strategy allocates -3 past existing -2
    const suffixed = await service.installPack(
      "db-ops-hygiene-kit",
      { collisionStrategy: "suffix", projectId: PROJECT_B_ID },
      ADMIN_USER,
    );
    expect(suffixed.createdResources.sops[0]).toMatchObject({
      slug: "db-slow-query-vacuum-hygiene-3",
      status: "draft",
      action: "created",
    });
    expect(sopStore.get("db-slow-query-vacuum-hygiene-3")?.status).toBe(
      "draft",
    );

    // Skip strategy leaves colliding SOP untouched and records action="skipped"
    const skipped = await service.installPack(
      "db-ops-hygiene-kit",
      { collisionStrategy: "skip" },
      ADMIN_USER,
    );
    expect(skipped.createdResources.sops[0]).toMatchObject({
      slug: "db-slow-query-vacuum-hygiene",
      status: "draft",
      action: "skipped",
      id: null,
    });
    expect(sopStore.get("db-slow-query-vacuum-hygiene")?.status).toBe(
      "published",
    );

    // High-risk custom pack requires explicit acknowledgeRisk=true
    const risky = makeValidCustomManifest({
      slug: "org-risky-pack",
      declaredSurface: {
        tools: ["http.get"],
        egressHosts: [],
        envKeys: [],
        dangerousFlags: ["bypassSandbox"],
      },
    });
    await service.createCustomPack(
      { manifest: risky as unknown as Record<string, unknown> },
      ADMIN_USER,
    );

    await expect(
      service.installPack("org-risky-pack", {}, ADMIN_USER),
    ).rejects.toThrow(BadRequestException);

    const acked = await service.installPack(
      "org-risky-pack",
      { acknowledgeRisk: true },
      ADMIN_USER,
    );
    expect(acked.status).toBe("installed");

    // Tampered custom pack manifest fails SHA-256 verification on install
    const stored = customPackStore.get("org-risky-pack")!;
    stored.manifestJson = {
      ...stored.manifestJson,
      description: "tampered after signing",
    };
    await expect(
      service.installPack(
        "org-risky-pack",
        { acknowledgeRisk: true, collisionStrategy: "suffix" },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it("degrades cleanly to plan_only when sops table is absent (42P01) and fails-open on audit errors", async () => {
    const { service, installStore } = createHarness({
      sopTableMissing: true,
      auditThrows: true,
    });

    const result = await service.installPack(
      "security-drift-audit-kit",
      { projectId: PROJECT_A_ID },
      ADMIN_USER,
    );

    expect(result.status).toBe("installed");
    expect(result.sopPersistenceMode).toBe("plan_only");
    expect(result.allDraftOrDisabled).toBe(true);
    expect(result.createdResources.sops[0]).toMatchObject({
      id: null,
      slug: "security-config-capability-drift-audit",
      status: "draft",
      action: "planned",
    });
    expect(installStore).toHaveLength(1);
  });

  it("rejects >256-char string params and >255-char rendered SOP titles with 400 BadRequestException before INSERT", async () => {
    const { service, sopStore, installStore, spies } = createHarness();

    // >256-char string parameter rejected in resolvePackParameters and installPack
    const over256 = "x".repeat(257);
    expect(() =>
      resolvePackParameters(
        [
          {
            key: "serviceName",
            label: "Service",
            description: "Target service name",
            type: "string",
            required: true,
          },
        ],
        { serviceName: over256 },
      ),
    ).toThrow(BadRequestException);

    await expect(
      service.installPack(
        "release-canary-gate-kit",
        {
          params: {
            repoSlug: over256,
          },
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Valid <=256-char parameter that pushes composite renderedTitle over 255 chars -> 400 BEFORE INSERT
    const longTitlePack = makeValidCustomManifest({
      slug: "org-long-title-pack",
      parameters: [
        {
          key: "suffix",
          label: "Suffix",
          description: "Suffix appended to SOP title",
          type: "string",
          required: true,
        },
      ],
      sopTemplates: [
        {
          slug: "org-long-title-sop",
          title: `Operational Verification Runbook For Service — {{suffix}}`,
          summary: "Check long rendered title guard.",
          initialStatus: "draft",
          frontMatter: {
            capabilities: ["http"],
            acceptance: [{ kind: "command", run: "true" }],
            constraints: { maxDurationSec: 300 },
          },
          bodyMarkdown: "# Body\n{{suffix}}",
        },
      ],
    });
    await service.createCustomPack(
      { manifest: longTitlePack as unknown as Record<string, unknown> },
      ADMIN_USER,
    );

    const validParam240 = "a".repeat(240); // <= 256 chars, but renderedTitle is 47 + 240 = 287 > 255
    await expect(
      service.installPack(
        "org-long-title-pack",
        { params: { suffix: validParam240 } },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(sopStore.size).toBe(0);
    expect(installStore).toHaveLength(0);
    expect(spies.sopRepoSave).not.toHaveBeenCalled();
    expect(spies.installRepoSave).not.toHaveBeenCalled();
  });

  it("rolls back SOP #1 cleanly inside DataSource.transaction when SOP #2 fails, leaving zero orphaned SOPs", async () => {
    const { service, sopStore, installStore } = createHarness({
      failSopSaveOnSlug: "atomic-sop-two",
    });

    const twoSopPack = makeValidCustomManifest({
      slug: "org-two-sop-atomic-pack",
      sopTemplates: [
        {
          slug: "atomic-sop-one",
          title: "Atomic SOP One",
          summary: "First SOP in transaction.",
          initialStatus: "draft",
          frontMatter: {
            capabilities: ["http"],
            acceptance: [{ kind: "command", run: "true" }],
            constraints: { maxDurationSec: 300 },
          },
          bodyMarkdown: "# One",
        },
        {
          slug: "atomic-sop-two",
          title: "Atomic SOP Two",
          summary: "Second SOP fails mid-install.",
          initialStatus: "draft",
          frontMatter: {
            capabilities: ["http"],
            acceptance: [{ kind: "command", run: "true" }],
            constraints: { maxDurationSec: 300 },
          },
          bodyMarkdown: "# Two",
        },
      ],
    });

    await service.createCustomPack(
      { manifest: twoSopPack as unknown as Record<string, unknown> },
      ADMIN_USER,
    );

    await expect(
      service.installPack("org-two-sop-atomic-pack", {}, ADMIN_USER),
    ).rejects.toThrow('Simulated DB write failure on "atomic-sop-two"');

    // Transaction rolled back SOP #1 cleanly -> zero orphaned SOPs and zero install records
    expect(sopStore.has("atomic-sop-one")).toBe(false);
    expect(sopStore.has("atomic-sop-two")).toBe(false);
    expect(sopStore.size).toBe(0);
    expect(installStore).toHaveLength(0);
  });

  it("scopes listInstalls for non-ADMIN callers to own installs or member projects and blocks unauthorized projectId with 403", async () => {
    const { service, installStore } = createHarness({
      projectMemberships: [
        { projectId: PROJECT_A_ID, userId: REGULAR_USER.id, role: "viewer" },
      ],
    });

    // ADMIN installs into PROJECT_A, PROJECT_B, and unscoped (null)
    const installA = await service.installPack(
      "release-canary-gate-kit",
      { projectId: PROJECT_A_ID, slugPrefix: "proj-a" },
      ADMIN_USER,
    );
    const installB = await service.installPack(
      "db-ops-hygiene-kit",
      { projectId: PROJECT_B_ID, slugPrefix: "proj-b" },
      ADMIN_USER,
    );
    const installUnscopedAdmin = await service.installPack(
      "security-drift-audit-kit",
      { slugPrefix: "unscoped-admin" },
      ADMIN_USER,
    );

    // Simulate a historical install created by REGULAR_USER (unscoped)
    installStore.push({
      id: randomUUID(),
      packSlug: "sre-incident-triage-kit",
      packVersion: "1.0.0",
      projectId: null,
      manifestSha256: "a".repeat(64),
      status: "installed",
      createdResources: {
        sopPersistenceMode: "plan_only",
        allDraftOrDisabled: true,
        sops: [],
        roleSpecs: [],
        triggerTemplates: [],
        warnings: [],
      },
      installedBy: REGULAR_USER.id,
      installedAt: new Date(Date.now() + 1000),
      createdAt: new Date(Date.now() + 1000),
    });

    // Non-ADMIN sees ONLY PROJECT_A (member) + own install; NEVER PROJECT_B or unscoped ADMIN install
    const userList = await service.listInstalls({}, REGULAR_USER);
    expect(userList.total).toBe(2);
    const userVisibleIds = userList.items.map((item) => item.id);
    expect(userVisibleIds).toContain(installA.installId);
    expect(userVisibleIds).not.toContain(installB.installId);
    expect(userVisibleIds).not.toContain(installUnscopedAdmin.installId);

    // Non-ADMIN explicitly filtering by authorized PROJECT_A succeeds
    const userProjectA = await service.listInstalls(
      { projectId: PROJECT_A_ID },
      REGULAR_USER,
    );
    expect(userProjectA.total).toBe(1);
    expect(userProjectA.items[0].id).toBe(installA.installId);

    // Non-ADMIN explicitly filtering by unauthorized PROJECT_B gets 403 Forbidden
    await expect(
      service.listInstalls({ projectId: PROJECT_B_ID }, REGULAR_USER),
    ).rejects.toThrow(ForbiddenException);

    // ADMIN sees all 4 installs and can filter by PROJECT_B freely
    const adminAll = await service.listInstalls({}, ADMIN_USER);
    expect(adminAll.total).toBe(4);
    const adminProjectB = await service.listInstalls(
      { projectId: PROJECT_B_ID },
      ADMIN_USER,
    );
    expect(adminProjectB.total).toBe(1);
    expect(adminProjectB.items[0].id).toBe(installB.installId);
  });
});

describe("DTO Validation — Whitelisting, Enum & Digest Guards", () => {
  it("validates query and body DTO constraints cleanly", async () => {
    const okList = plainToInstance(ListRunbookPacksQueryDto, {
      category: "sre",
      search: "triage",
      source: "builtin",
    });
    expect(await validate(okList)).toHaveLength(0);

    const badList = plainToInstance(ListRunbookPacksQueryDto, {
      category: "not-a-category",
    });
    expect((await validate(badList)).length).toBeGreaterThan(0);

    const badInstalls = plainToInstance(ListRunbookPackInstallsQueryDto, {
      limit: 500,
      projectId: "not-a-uuid",
    });
    expect((await validate(badInstalls)).length).toBeGreaterThanOrEqual(2);

    const badCustom = plainToInstance(CreateCustomRunbookPackDto, {
      manifest: {},
      expectedManifestSha256: "short-hash",
    });
    expect((await validate(badCustom)).length).toBeGreaterThan(0);

    const okPreflight = plainToInstance(PreflightRunbookPackDto, {
      projectId: PROJECT_A_ID,
      slugPrefix: "team-ops",
      availableEnvKeys: ["PROMETHEUS_BASE_URL"],
    });
    expect(await validate(okPreflight)).toHaveLength(0);

    const badInstall = plainToInstance(InstallRunbookPackDto, {
      collisionStrategy: "overwrite",
    });
    expect((await validate(badInstall)).length).toBeGreaterThan(0);
  });
});

describe("RunbookPacksController — RBAC Metadata, Zero @WriteGuard & Route Ordering", () => {
  it("declares JwtAuthGuard, explicit @Roles on every route, zero @WriteGuard, HTTP 200 on action POSTs, and static routes strictly before :slug", () => {
    const basePath = Reflect.getMetadata(PATH_METADATA, RunbookPacksController);
    expect(basePath).toBe("runbook-packs");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      RunbookPacksController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = RunbookPacksController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof RunbookPacksController] === "function",
    );

    const routes: Array<{
      name: string;
      path: string;
      roles: UserRole[];
      httpCode?: number;
    }> = [];

    for (const name of methodNames) {
      const handler = proto[name as keyof RunbookPacksController] as object;
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      const routeMethod = Reflect.getMetadata(METHOD_METADATA, handler);
      if (routePath === undefined || routeMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, handler) as
        number | undefined;

      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      expect(writeGuard).toBeUndefined();
      routes.push({ name, path: routePath, roles: roles!, httpCode });
    }

    expect(routes).toHaveLength(5);

    // Static routes ("", "installs", "custom") MUST strictly precede ":slug" routes
    const firstParamIdx = routes.findIndex((r) => r.path.includes(":slug"));
    expect(firstParamIdx).toBe(3);
    const staticAfterParam = routes
      .slice(firstParamIdx)
      .filter((r) => !r.path.includes(":slug"));
    expect(staticAfterParam).toEqual([]);

    const byName = new Map(routes.map((r) => [r.name, r]));
    expect(byName.get("listPacks")?.roles).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("listInstalls")?.roles).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("createCustomPack")?.roles).toEqual([UserRole.ADMIN]);
    expect(byName.get("preflightPack")?.roles).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("preflightPack")?.httpCode).toBe(HttpStatus.OK);
    expect(byName.get("installPack")?.roles).toEqual([UserRole.ADMIN]);
    expect(byName.get("installPack")?.httpCode).toBe(HttpStatus.OK);
  });
});
