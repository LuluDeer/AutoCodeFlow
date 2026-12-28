// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1090 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import {
  getMetadataArgsStorage,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import { AddProjectAiDefaultsAndUserPrefs1790000000437 } from "../../../migrations/1790000000437-AddProjectAiDefaultsAndUserPrefs";
import type { AgentSessionFolder } from "../../agent/session-folders/entities/agent-session-folder.entity";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type {
  ProjectMember,
  ProjectRole,
} from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import { AiDefaultsCascadeController } from "../ai-defaults-cascade.controller";
import {
  AiDefaultsCascadeService,
  PROJECT_AI_DEFAULTS_AUDIT_ACTION,
  PROJECT_AI_DEFAULTS_AUDIT_RESOURCE,
} from "../ai-defaults-cascade.service";
import {
  normalizeLockedFields,
  normalizePinnedPresetIds,
  normalizeSamplingParams,
  resolveAiDefaultsCascade,
  SYSTEM_AI_DEFAULTS,
} from "../cascade-resolver.util";
import {
  ResolveAiDefaultsDto,
  UpdateUserWorkbenchPrefDto,
  UpsertProjectAiDefaultsDto,
} from "../dto/ai-defaults-cascade.dto";
import { ProjectAiDefaults } from "../entities/project-ai-defaults.entity";
import { UserWorkbenchPref } from "../entities/user-workbench-pref.entity";

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FOLDER_A_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const PRESET_1_ID = "11111111-1111-4111-8111-111111111111";
const PRESET_2_ID = "22222222-2222-4222-8222-222222222222";
const PRESET_3_ID = "33333333-3333-4333-8333-333333333333";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "ops-admin",
  email: "ops-admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER_A: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const REGULAR_USER_B: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

function makePresetUuid(n: number): string {
  return `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
}

function createHarness(options?: {
  auditThrows?: boolean;
  folders?: AgentSessionFolder[];
  members?: Array<{ projectId: string; userId: number; role: ProjectRole }>;
}) {
  const projectStore = new Map<string, ProjectAiDefaults>();
  const prefStore = new Map<number, UserWorkbenchPref>();
  const folderStore = new Map<string, AgentSessionFolder>(
    (options?.folders ?? []).map((f) => [f.id, f]),
  );
  const memberList = [...(options?.members ?? [])];
  const auditLogs: AuditLogPayload[] = [];

  const projectDefaultsRepo = {
    create(partial: Partial<ProjectAiDefaults>): ProjectAiDefaults {
      const now = new Date();
      return {
        projectId: partial.projectId ?? PROJECT_A_ID,
        defaultModelPresetId: partial.defaultModelPresetId ?? null,
        defaultModelRef: partial.defaultModelRef ?? null,
        defaultParams: { ...(partial.defaultParams ?? {}) },
        systemPromptAddendum: partial.systemPromptAddendum ?? null,
        lockedFields: [...(partial.lockedFields ?? [])],
        updatedBy: partial.updatedBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    async findOne(opts: { where: { projectId: string } }) {
      const row = projectStore.get(opts.where.projectId);
      if (!row) return null;
      return {
        ...row,
        defaultParams: { ...row.defaultParams },
        lockedFields: [...row.lockedFields],
      };
    },
    insert: jest.fn(async (entity: ProjectAiDefaults) => {
      if (projectStore.has(entity.projectId)) {
        const dupErr = Object.assign(
          new Error("duplicate key value violates unique constraint"),
          {
            code: "23505",
          },
        );
        throw dupErr;
      }
      const now = new Date();
      const saved: ProjectAiDefaults = {
        ...entity,
        defaultParams: { ...(entity.defaultParams ?? {}) },
        lockedFields: [...(entity.lockedFields ?? [])],
        createdAt: entity.createdAt ?? now,
        updatedAt: entity.updatedAt ?? now,
      };
      projectStore.set(saved.projectId, saved);
      return { identifiers: [{ projectId: saved.projectId }], raw: [] };
    }),
    update: jest.fn(
      async (
        criteria: { projectId: string },
        partial: Partial<ProjectAiDefaults>,
      ) => {
        const existing = projectStore.get(criteria.projectId);
        if (!existing) return { affected: 0, raw: [] };
        const updated: ProjectAiDefaults = {
          ...existing,
          ...partial,
          projectId: existing.projectId,
          defaultParams:
            partial.defaultParams !== undefined
              ? { ...partial.defaultParams }
              : { ...existing.defaultParams },
          lockedFields:
            partial.lockedFields !== undefined
              ? [...partial.lockedFields]
              : [...existing.lockedFields],
          updatedAt: partial.updatedAt ?? new Date(),
        };
        projectStore.set(existing.projectId, updated);
        return { affected: 1, raw: [] };
      },
    ),
    async save(entity: ProjectAiDefaults): Promise<ProjectAiDefaults> {
      const existing = projectStore.get(entity.projectId);
      const now = new Date();
      const saved: ProjectAiDefaults = {
        ...entity,
        defaultParams: { ...(entity.defaultParams ?? {}) },
        lockedFields: [...(entity.lockedFields ?? [])],
        createdAt: existing?.createdAt ?? entity.createdAt ?? now,
        updatedAt: now,
      };
      projectStore.set(saved.projectId, saved);
      return {
        ...saved,
        defaultParams: { ...saved.defaultParams },
        lockedFields: [...saved.lockedFields],
      };
    },
  } as unknown as Repository<ProjectAiDefaults>;

  const userPrefsRepo = {
    create(partial: Partial<UserWorkbenchPref>): UserWorkbenchPref {
      return {
        userId: partial.userId ?? 0,
        pinnedPresetIds: [...(partial.pinnedPresetIds ?? [])],
        ephemeralByDefault: partial.ephemeralByDefault ?? false,
        defaultSamplingParams: { ...(partial.defaultSamplingParams ?? {}) },
        updatedAt: partial.updatedAt ?? new Date(),
      };
    },
    async findOne(opts: { where: { userId: number } }) {
      const row = prefStore.get(opts.where.userId);
      if (!row) return null;
      return {
        ...row,
        pinnedPresetIds: [...row.pinnedPresetIds],
        defaultSamplingParams: { ...row.defaultSamplingParams },
      };
    },
    insert: jest.fn(async (entity: UserWorkbenchPref) => {
      if (prefStore.has(entity.userId)) {
        const dupErr = Object.assign(
          new Error("duplicate key value violates unique constraint"),
          {
            code: "23505",
          },
        );
        throw dupErr;
      }
      const saved: UserWorkbenchPref = {
        ...entity,
        pinnedPresetIds: [...(entity.pinnedPresetIds ?? [])],
        defaultSamplingParams: { ...(entity.defaultSamplingParams ?? {}) },
        updatedAt: entity.updatedAt ?? new Date(),
      };
      prefStore.set(saved.userId, saved);
      return { identifiers: [{ userId: saved.userId }], raw: [] };
    }),
    update: jest.fn(
      async (
        criteria: { userId: number },
        partial: Partial<UserWorkbenchPref>,
      ) => {
        const existing = prefStore.get(criteria.userId);
        if (!existing) return { affected: 0, raw: [] };
        const updated: UserWorkbenchPref = {
          ...existing,
          ...partial,
          userId: existing.userId,
          pinnedPresetIds:
            partial.pinnedPresetIds !== undefined
              ? [...partial.pinnedPresetIds]
              : [...existing.pinnedPresetIds],
          defaultSamplingParams:
            partial.defaultSamplingParams !== undefined
              ? { ...partial.defaultSamplingParams }
              : { ...existing.defaultSamplingParams },
          updatedAt: partial.updatedAt ?? new Date(),
        };
        prefStore.set(existing.userId, updated);
        return { affected: 1, raw: [] };
      },
    ),
    async save(entity: UserWorkbenchPref): Promise<UserWorkbenchPref> {
      const saved: UserWorkbenchPref = {
        ...entity,
        pinnedPresetIds: [...(entity.pinnedPresetIds ?? [])],
        defaultSamplingParams: { ...(entity.defaultSamplingParams ?? {}) },
        updatedAt: new Date(),
      };
      prefStore.set(saved.userId, saved);
      return {
        ...saved,
        pinnedPresetIds: [...saved.pinnedPresetIds],
        defaultSamplingParams: { ...saved.defaultSamplingParams },
      };
    },
  } as unknown as Repository<UserWorkbenchPref>;

  const folderRepo = {
    async findOne(opts: { where: { id: string } }) {
      return folderStore.get(opts.where.id) ?? null;
    },
  } as unknown as Repository<AgentSessionFolder>;

  const projectMemberRepo = {
    findOne: jest.fn(
      async (opts: { where: { projectId: string; userId: number } }) => {
        const match = memberList.find(
          (m) =>
            m.projectId.toLowerCase() === opts.where.projectId.toLowerCase() &&
            m.userId === opts.where.userId,
        );
        return match ? ({ ...match } as ProjectMember) : null;
      },
    ),
  } as unknown as Repository<ProjectMember>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (options?.auditThrows) {
        throw new Error("audit sink unavailable");
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new AiDefaultsCascadeService(
    projectDefaultsRepo,
    userPrefsRepo,
    audit,
    folderRepo,
    projectMemberRepo,
  );

  return {
    service,
    projectStore,
    prefStore,
    projectDefaultsRepo: projectDefaultsRepo as unknown as {
      insert: jest.Mock;
      update: jest.Mock;
    },
    userPrefsRepo: userPrefsRepo as unknown as {
      insert: jest.Mock;
      update: jest.Mock;
    },
    auditLogs,
    audit,
  };
}

describe("AddProjectAiDefaultsAndUserPrefs1790000000437 — Migration Symmetry & Entity Hygiene", () => {
  it("runs symmetric up() and down() DDL with integer user IDs, timestamptz, and zero entity @Index decorators", async () => {
    const migration = new AddProjectAiDefaultsAndUserPrefs1790000000437();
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
      'CREATE TABLE IF NOT EXISTS "project_ai_defaults"',
    );
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "user_workbench_prefs"',
    );
    expect(joinedUp).toContain('"updated_by" integer NULL');
    expect(joinedUp).toContain('"user_id" integer PRIMARY KEY');
    expect(joinedUp).not.toMatch(/"updated_by"\s+uuid/i);
    expect(joinedUp).not.toMatch(/"user_id"\s+uuid/i);
    expect(joinedUp).toContain("timestamptz");
    expect(joinedUp).toContain('jsonb_array_length("pinned_preset_ids") <= 8');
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

    expect(createdIndexes).toHaveLength(3);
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
      "project_ai_defaults",
      "user_workbench_prefs",
    ]);
    expect(droppedTables).toEqual([...createdTables].reverse());

    // Entities must declare zero @Index / @Unique decorators
    const storage = getMetadataArgsStorage();
    const entityTargets = new Set<unknown>([
      ProjectAiDefaults,
      UserWorkbenchPref,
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

describe("resolveAiDefaultsCascade — Precedence, Provenance, Lock Enforcement & Bounds", () => {
  it("falls back cleanly to SYSTEM_AI_DEFAULTS with system provenance when all layers are empty", () => {
    const res = resolveAiDefaultsCascade({});

    expect(res.effective).toEqual(SYSTEM_AI_DEFAULTS);
    expect(res.rejectedOverrides).toEqual([]);
    for (const field of Object.keys(res.provenance) as Array<
      keyof typeof res.provenance
    >) {
      expect(res.provenance[field]).toEqual({
        source: "system",
        locked: false,
      });
    }
  });

  it("applies exact precedence Session > Folder > Project > System with accurate provenance", () => {
    const res = resolveAiDefaultsCascade({
      projectDefaults: {
        defaultModelPresetId: PRESET_1_ID,
        defaultModelRef: "openai/gpt-4o",
        defaultParams: {
          temperature: 0.3,
          topP: 0.85,
          maxTokens: 8192,
          reasoningEffort: "low",
        },
        systemPromptAddendum: "Project baseline rule.",
        lockedFields: [],
      },
      folderDefaults: {
        modelRef: "anthropic/claude-3-7-sonnet",
        topP: 0.9,
        maxTokens: 16384,
        systemPromptAddendum: "Folder context rule.",
      },
      sessionOverrides: {
        maxTokens: 32768,
        reasoningEffort: "high",
      },
    });

    expect(res.rejectedOverrides).toEqual([]);
    expect(res.effective).toEqual({
      modelPresetId: PRESET_1_ID,
      modelRef: "anthropic/claude-3-7-sonnet",
      temperature: 0.3,
      topP: 0.9,
      maxTokens: 32768,
      reasoningEffort: "high",
      systemPromptAddendum: "Folder context rule.",
    });

    expect(res.provenance).toEqual({
      modelPresetId: { source: "project", locked: false },
      modelRef: { source: "folder", locked: false },
      temperature: { source: "project", locked: false },
      topP: { source: "folder", locked: false },
      maxTokens: { source: "session", locked: false },
      reasoningEffort: { source: "session", locked: false },
      systemPromptAddendum: { source: "folder", locked: false },
    });
  });

  it("enforces project lockedFields by rejecting both folder and session overrides", () => {
    const res = resolveAiDefaultsCascade({
      projectDefaults: {
        defaultModelPresetId: PRESET_1_ID,
        defaultModelRef: "openai/gpt-4o",
        defaultParams: {
          temperature: 0.2,
          topP: 0.8,
          maxTokens: 4096,
          reasoningEffort: "medium",
        },
        lockedFields: ["modelPresetId", "temperature", "reasoningEffort"],
      },
      folderDefaults: {
        modelPresetId: PRESET_2_ID,
        modelRef: "anthropic/claude-3-7-sonnet",
        temperature: 0.9,
        topP: 0.95,
      },
      sessionOverrides: {
        modelPresetId: PRESET_3_ID,
        temperature: 1.5,
        reasoningEffort: "high",
        maxTokens: 12000,
      },
    });

    expect(res.effective).toEqual({
      modelPresetId: PRESET_1_ID,
      modelRef: "anthropic/claude-3-7-sonnet",
      temperature: 0.2,
      topP: 0.95,
      maxTokens: 12000,
      reasoningEffort: "medium",
      systemPromptAddendum: null,
    });

    expect(res.provenance.modelPresetId).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(res.provenance.temperature).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(res.provenance.reasoningEffort).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(res.provenance.modelRef).toEqual({
      source: "folder",
      locked: false,
    });
    expect(res.provenance.topP).toEqual({ source: "folder", locked: false });
    expect(res.provenance.maxTokens).toEqual({
      source: "session",
      locked: false,
    });

    expect(res.rejectedOverrides).toHaveLength(5);
    expect(
      res.rejectedOverrides.map((r) => [r.field, r.attemptedSource]),
    ).toEqual([
      ["modelPresetId", "folder"],
      ["modelPresetId", "session"],
      ["temperature", "folder"],
      ["temperature", "session"],
      ["reasoningEffort", "session"],
    ]);
    for (const item of res.rejectedOverrides) {
      expect(item.reason).toContain("locked by project policy");
    }
  });

  it("enforces lock even when project did not specify an explicit value (falls back to system default) and ignores identical no-op overrides", () => {
    const res = resolveAiDefaultsCascade({
      projectDefaults: {
        defaultParams: { topP: 0.9 },
        lockedFields: ["temperature", "topP"],
      },
      folderDefaults: {
        temperature: 1.2, // differs from locked system default 0.7 -> rejected
        topP: 0.9, // identical to locked project value 0.9 -> no conflict
      },
      sessionOverrides: {
        topP: 0.9, // identical -> no conflict
      },
    });

    expect(res.effective.temperature).toBe(SYSTEM_AI_DEFAULTS.temperature);
    expect(res.provenance.temperature).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(res.effective.topP).toBe(0.9);
    expect(res.provenance.topP).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(res.rejectedOverrides).toEqual([
      {
        field: "temperature",
        attemptedSource: "folder",
        reason:
          "Field 'temperature' is locked by project policy; folder override rejected.",
      },
    ]);
  });

  it("validates sampling bounds strictly (temperature 0..2, topP 0..1, maxTokens 64..200000, reasoningEffort enum)", () => {
    // Valid boundary values
    expect(
      normalizeSamplingParams({
        temperature: 0,
        topP: 0,
        maxTokens: 64,
        reasoningEffort: "low",
      }),
    ).toEqual({
      temperature: 0,
      topP: 0,
      maxTokens: 64,
      reasoningEffort: "low",
    });
    expect(
      normalizeSamplingParams({
        temperature: 2,
        topP: 1,
        maxTokens: 200_000,
        reasoningEffort: "high",
      }),
    ).toEqual({
      temperature: 2,
      topP: 1,
      maxTokens: 200_000,
      reasoningEffort: "high",
    });

    // Out-of-bounds temperature
    expect(() => normalizeSamplingParams({ temperature: -0.01 })).toThrow(
      BadRequestException,
    );
    expect(() => normalizeSamplingParams({ temperature: 2.01 })).toThrow(
      BadRequestException,
    );
    expect(() => normalizeSamplingParams({ temperature: Number.NaN })).toThrow(
      BadRequestException,
    );

    // Out-of-bounds topP
    expect(() => normalizeSamplingParams({ topP: -0.01 })).toThrow(
      BadRequestException,
    );
    expect(() => normalizeSamplingParams({ topP: 1.01 })).toThrow(
      BadRequestException,
    );

    // Out-of-bounds or fractional maxTokens
    expect(() => normalizeSamplingParams({ maxTokens: 63 })).toThrow(
      BadRequestException,
    );
    expect(() => normalizeSamplingParams({ maxTokens: 200_001 })).toThrow(
      BadRequestException,
    );
    expect(() => normalizeSamplingParams({ maxTokens: 512.5 })).toThrow(
      BadRequestException,
    );

    // Invalid reasoningEffort
    expect(() =>
      normalizeSamplingParams({
        reasoningEffort: "ultra" as "high",
      }),
    ).toThrow(BadRequestException);

    // Unsupported locked field
    expect(() => normalizeLockedFields(["systemPromptAddendum"])).toThrow(
      BadRequestException,
    );
    expect(() => normalizeLockedFields(["nonexistent"])).toThrow(
      BadRequestException,
    );

    // Max 8 pinned presets & UUID validation
    const eightIds = Array.from({ length: 8 }, (_, i) => makePresetUuid(i + 1));
    expect(normalizePinnedPresetIds(eightIds)).toEqual(eightIds);

    const nineIds = Array.from({ length: 9 }, (_, i) => makePresetUuid(i + 1));
    expect(() => normalizePinnedPresetIds(nineIds)).toThrow(
      BadRequestException,
    );
    expect(() => normalizePinnedPresetIds(["not-a-uuid"])).toThrow(
      BadRequestException,
    );
  });
});

describe("AiDefaultsCascadeService — Persistence, User Scoping, Live Cascade & Audit", () => {
  it("isolates user workbench preferences strictly to req.user.id and enforces max-8 pinned presets", async () => {
    const { service } = createHarness();

    // Unconfigured defaults
    const initialA = await service.getMyWorkbenchPrefs(REGULAR_USER_A);
    expect(initialA).toEqual({
      userId: REGULAR_USER_A.id,
      pinnedPresetIds: [],
      ephemeralByDefault: false,
      defaultSamplingParams: {},
      updatedAt: null,
    });

    // Update user A
    const eightPresets = [
      DEFAULT_PROJECT_ID,
      ...Array.from({ length: 7 }, (_, i) => makePresetUuid(i + 1)),
    ];
    const savedA = await service.upsertMyWorkbenchPrefs(REGULAR_USER_A, {
      pinnedPresetIds: eightPresets,
      ephemeralByDefault: true,
      defaultSamplingParams: {
        temperature: 0.4,
        topP: 0.9,
        maxTokens: 8192,
        reasoningEffort: "high",
      },
    });
    expect(savedA.userId).toBe(REGULAR_USER_A.id);
    expect(savedA.pinnedPresetIds).toEqual(eightPresets);
    expect(savedA.ephemeralByDefault).toBe(true);
    expect(savedA.defaultSamplingParams).toEqual({
      temperature: 0.4,
      topP: 0.9,
      maxTokens: 8192,
      reasoningEffort: "high",
    });
    expect(savedA.updatedAt).not.toBeNull();

    // User B stays unaffected
    const initialB = await service.getMyWorkbenchPrefs(REGULAR_USER_B);
    expect(initialB.userId).toBe(REGULAR_USER_B.id);
    expect(initialB.pinnedPresetIds).toEqual([]);
    expect(initialB.ephemeralByDefault).toBe(false);

    // Partial update preserves existing fields
    const partialA = await service.upsertMyWorkbenchPrefs(REGULAR_USER_A, {
      ephemeralByDefault: false,
    });
    expect(partialA.pinnedPresetIds).toEqual(eightPresets);
    expect(partialA.ephemeralByDefault).toBe(false);
    expect(partialA.defaultSamplingParams.temperature).toBe(0.4);

    // Rejects >8 pinned presets
    await expect(
      service.upsertMyWorkbenchPrefs(REGULAR_USER_A, {
        pinnedPresetIds: Array.from({ length: 9 }, (_, i) =>
          makePresetUuid(i + 1),
        ),
      }),
    ).rejects.toThrow(BadRequestException);

    // Rejects out-of-bounds sampling params
    await expect(
      service.upsertMyWorkbenchPrefs(REGULAR_USER_A, {
        defaultSamplingParams: { maxTokens: 32 },
      }),
    ).rejects.toThrow(BadRequestException);

    // Supports ApiKeyUser scoped to apiKeyUser.userId
    const apiKeyPrincipal: ApiKeyUser = {
      type: "apiKey",
      userId: REGULAR_USER_A.id,
      keyPrefix: "acf_test",
      apiKeyId: 7,
      scope: "manage",
    };
    const viaApiKey = await service.getMyWorkbenchPrefs(apiKeyPrincipal);
    expect(viaApiKey.userId).toBe(REGULAR_USER_A.id);
    expect(viaApiKey.pinnedPresetIds).toEqual(eightPresets);

    // Rejects missing user
    await expect(service.getMyWorkbenchPrefs(undefined)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("returns clean default object for unconfigured project and upserts + logs audit on ADMIN update", async () => {
    const { service, auditLogs } = createHarness();

    const unconfigured = await service.getProjectDefaults(DEFAULT_PROJECT_ID);
    expect(unconfigured).toEqual({
      projectId: DEFAULT_PROJECT_ID,
      configured: false,
      defaultModelPresetId: null,
      defaultModelRef: null,
      defaultParams: {},
      systemPromptAddendum: null,
      lockedFields: [],
      updatedBy: null,
      createdAt: null,
      updatedAt: null,
    });

    const created = await service.upsertProjectDefaults(
      DEFAULT_PROJECT_ID,
      {
        defaultModelPresetId: PRESET_1_ID,
        defaultModelRef: "openai/gpt-4o",
        defaultParams: {
          temperature: 0.25,
          topP: 0.9,
          maxTokens: 16384,
          reasoningEffort: "high",
        },
        systemPromptAddendum: "Always output concise verification steps.",
        lockedFields: ["modelPresetId", "temperature", "temperature"],
      },
      ADMIN_USER,
    );

    expect(created.configured).toBe(true);
    expect(created.projectId).toBe(DEFAULT_PROJECT_ID);
    expect(created.defaultModelPresetId).toBe(PRESET_1_ID);
    expect(created.defaultModelRef).toBe("openai/gpt-4o");
    expect(created.lockedFields).toEqual(["modelPresetId", "temperature"]);
    expect(created.updatedBy).toBe(ADMIN_USER.id);
    expect(created.createdAt).not.toBeNull();
    expect(created.updatedAt).not.toBeNull();

    // Audit log recorded with exact action & metadata (without raw prompt leak)
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: PROJECT_AI_DEFAULTS_AUDIT_ACTION,
      resource: PROJECT_AI_DEFAULTS_AUDIT_RESOURCE,
      resourceId: DEFAULT_PROJECT_ID,
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      result: "success",
      detail: {
        projectId: DEFAULT_PROJECT_ID,
        isCreate: true,
        defaultModelPresetId: PRESET_1_ID,
        defaultModelRef: "openai/gpt-4o",
        lockedFields: ["modelPresetId", "temperature"],
        hasSystemPromptAddendum: true,
      },
    });

    // Clearing nullable fields with explicit null works on update
    const updated = await service.upsertProjectDefaults(
      DEFAULT_PROJECT_ID,
      {
        defaultModelPresetId: null,
        systemPromptAddendum: null,
      },
      ADMIN_USER,
    );
    expect(updated.defaultModelPresetId).toBeNull();
    expect(updated.systemPromptAddendum).toBeNull();
    expect(updated.defaultModelRef).toBe("openai/gpt-4o");
    expect(auditLogs).toHaveLength(2);
    expect(auditLogs[1]?.detail?.isCreate).toBe(false);
  });

  it("keeps project defaults upsert fail-open when AuditService throws", async () => {
    const { service } = createHarness({ auditThrows: true });

    const saved = await service.upsertProjectDefaults(
      PROJECT_A_ID,
      {
        defaultModelRef: "openai/gpt-4.1",
        defaultParams: { temperature: 0.5 },
      },
      ADMIN_USER,
    );
    expect(saved.configured).toBe(true);
    expect(saved.defaultModelRef).toBe("openai/gpt-4.1");
  });

  it("runs live cascade resolution against stored project defaults and optional DB folder", async () => {
    const privateFolderOfAlice: AgentSessionFolder = {
      id: FOLDER_A_ID,
      ownerUserId: REGULAR_USER_A.id,
      projectId: PROJECT_A_ID,
      scope: "private",
      name: "Alice Coding",
      color: null,
      icon: null,
      sortOrder: 0,
      systemPromptOverride: "Use TypeScript strict mode.",
      boundKbDocIds: [],
      kbFolderPrefix: null,
      defaultModelRef: "anthropic/claude-3-7-sonnet",
      defaultEmployeeId: null,
      defaultExecutorId: null,
      defaultWorkingDir: null,
      memoryMode: "inherit",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const { service } = createHarness({
      folders: [privateFolderOfAlice],
      members: [
        { projectId: PROJECT_A_ID, userId: REGULAR_USER_A.id, role: "viewer" },
      ],
    });

    await service.upsertProjectDefaults(
      PROJECT_A_ID,
      {
        defaultModelPresetId: PRESET_1_ID,
        defaultModelRef: "openai/gpt-4o",
        defaultParams: { temperature: 0.1, maxTokens: 8192 },
        lockedFields: ["temperature"],
      },
      ADMIN_USER,
    );

    // Resolve with stored project + explicit folderDefaults + sessionOverrides
    const live = await service.resolveCascade(
      {
        projectId: PROJECT_A_ID,
        folderDefaults: {
          modelRef: "anthropic/claude-3-7-sonnet",
          temperature: 1.0,
          topP: 0.85,
        },
        sessionOverrides: {
          temperature: 1.5,
          maxTokens: 32000,
        },
      },
      REGULAR_USER_A,
    );

    expect(live.effective).toEqual({
      modelPresetId: PRESET_1_ID,
      modelRef: "anthropic/claude-3-7-sonnet",
      temperature: 0.1,
      topP: 0.85,
      maxTokens: 32000,
      reasoningEffort: "medium",
      systemPromptAddendum: null,
    });
    expect(live.provenance.temperature).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(live.rejectedOverrides).toHaveLength(2);

    // Resolve via folderId (inherits folder.projectId and folder defaults)
    const viaFolder = await service.resolveCascade(
      {
        folderId: FOLDER_A_ID,
        sessionOverrides: { reasoningEffort: "high" },
      },
      REGULAR_USER_A,
    );
    expect(viaFolder.effective.modelRef).toBe("anthropic/claude-3-7-sonnet");
    expect(viaFolder.effective.systemPromptAddendum).toBe(
      "Use TypeScript strict mode.",
    );
    expect(viaFolder.effective.temperature).toBe(0.1);
    expect(viaFolder.provenance.temperature).toEqual({
      source: "project_locked",
      locked: true,
    });
    expect(viaFolder.provenance.reasoningEffort).toEqual({
      source: "session",
      locked: false,
    });

    // Another user cannot read Alice's private folder
    await expect(
      service.resolveCascade({ folderId: FOLDER_A_ID }, REGULAR_USER_B),
    ).rejects.toThrow(NotFoundException);
  });

  it("enforces cross-project access control on GET /projects/:projectId, POST /resolve { projectId }, and POST /resolve { folderId } (team folder)", async () => {
    const teamFolderInProjectA: AgentSessionFolder = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      ownerUserId: ADMIN_USER.id,
      projectId: PROJECT_A_ID,
      scope: "team",
      name: "Project A Team Folder",
      color: null,
      icon: null,
      sortOrder: 0,
      systemPromptOverride: "Confidential Project A system prompt.",
      boundKbDocIds: [],
      kbFolderPrefix: null,
      defaultModelRef: "anthropic/claude-3-7-sonnet",
      defaultEmployeeId: null,
      defaultExecutorId: null,
      defaultWorkingDir: null,
      memoryMode: "inherit",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const { service } = createHarness({
      folders: [teamFolderInProjectA],
      members: [
        { projectId: PROJECT_A_ID, userId: REGULAR_USER_A.id, role: "viewer" },
      ],
    });

    await service.upsertProjectDefaults(
      PROJECT_A_ID,
      {
        defaultModelRef: "openai/gpt-4o",
        systemPromptAddendum: "Secret Project A instructions.",
        lockedFields: ["temperature"],
      },
      ADMIN_USER,
    );

    const controller = new AiDefaultsCascadeController(service);

    // 1. Non-member USER (Bob) is rejected with 403 on GET /projects/:projectId
    await expect(
      controller.getProjectDefaults(PROJECT_A_ID, REGULAR_USER_B),
    ).rejects.toThrow(ForbiddenException);

    // 2. Non-member USER (Bob) is rejected with 403 on POST /resolve { projectId }
    await expect(
      service.resolveCascade({ projectId: PROJECT_A_ID }, REGULAR_USER_B),
    ).rejects.toThrow(ForbiddenException);

    // 3. Non-member USER (Bob) is rejected with 404 on POST /resolve { folderId } (other project's team folder)
    await expect(
      service.resolveCascade(
        { folderId: teamFolderInProjectA.id },
        REGULAR_USER_B,
      ),
    ).rejects.toThrow(NotFoundException);

    // 4. Member USER (Alice) succeeds on all three
    const memberView = await controller.getProjectDefaults(
      PROJECT_A_ID,
      REGULAR_USER_A,
    );
    expect(memberView.configured).toBe(true);
    expect(memberView.defaultModelRef).toBe("openai/gpt-4o");

    const memberTeamResolve = await service.resolveCascade(
      { folderId: teamFolderInProjectA.id },
      REGULAR_USER_A,
    );
    expect(memberTeamResolve.effective.systemPromptAddendum).toBe(
      "Confidential Project A system prompt.",
    );

    // 5. ADMIN bypasses membership requirement and succeeds
    const adminView = await controller.getProjectDefaults(
      PROJECT_A_ID,
      ADMIN_USER,
    );
    expect(adminView.configured).toBe(true);

    // 6. DEFAULT_PROJECT_ID remains readable by any authenticated USER
    const defaultProjView = await controller.getProjectDefaults(
      DEFAULT_PROJECT_ID,
      REGULAR_USER_B,
    );
    expect(defaultProjView.projectId).toBe(DEFAULT_PROJECT_ID);
  });

  it("recovers cleanly from concurrent PG 23505 insert races on upsertMyWorkbenchPrefs and upsertProjectDefaults without clobbering untouched fields", async () => {
    const {
      service,
      prefStore,
      projectStore,
      userPrefsRepo,
      projectDefaultsRepo,
    } = createHarness();

    // Simulate concurrent race on user_workbench_prefs:
    // Our first update sees 0 rows; before our insert lands, another request inserts
    // with pinnedPresetIds=[PRESET_1_ID], so our insert throws PG 23505!
    userPrefsRepo.insert.mockImplementationOnce(async () => {
      prefStore.set(REGULAR_USER_A.id, {
        userId: REGULAR_USER_A.id,
        pinnedPresetIds: [PRESET_1_ID],
        ephemeralByDefault: false,
        defaultSamplingParams: {},
        updatedAt: new Date(),
      });
      throw Object.assign(new Error("duplicate key"), {
        driverError: { code: "23505" },
      });
    });

    const recoveredPref = await service.upsertMyWorkbenchPrefs(REGULAR_USER_A, {
      ephemeralByDefault: true,
    });
    expect(recoveredPref.ephemeralByDefault).toBe(true);
    // Untouched column written by the concurrent winner was preserved!
    expect(recoveredPref.pinnedPresetIds).toEqual([PRESET_1_ID]);

    // Simulate concurrent race on project_ai_defaults:
    projectDefaultsRepo.insert.mockImplementationOnce(async () => {
      projectStore.set(PROJECT_A_ID, {
        projectId: PROJECT_A_ID,
        defaultModelPresetId: PRESET_2_ID,
        defaultModelRef: "anthropic/claude-3-7-sonnet",
        defaultParams: { temperature: 0.2 },
        systemPromptAddendum: "Winner addendum",
        lockedFields: ["temperature"],
        updatedBy: ADMIN_USER.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      throw Object.assign(new Error("duplicate key"), { code: "23505" });
    });

    const recoveredProj = await service.upsertProjectDefaults(
      PROJECT_A_ID,
      { defaultModelRef: "openai/gpt-4.1" },
      ADMIN_USER,
    );
    expect(recoveredProj.defaultModelRef).toBe("openai/gpt-4.1");
    // Untouched columns from the concurrent winner were preserved!
    expect(recoveredProj.defaultModelPresetId).toBe(PRESET_2_ID);
    expect(recoveredProj.systemPromptAddendum).toBe("Winner addendum");
    expect(recoveredProj.lockedFields).toEqual(["temperature"]);
  });
});

describe("DTO Validation — Bounds, Nullable Safety & UUID Shape", () => {
  it("preserves explicit null values without coercing to 0 and enforces sampling bounds & max-8 presets", async () => {
    const resolveDto = plainToInstance(ResolveAiDefaultsDto, {
      projectId: DEFAULT_PROJECT_ID,
      folderDefaults: {
        temperature: null,
        topP: null,
        maxTokens: null,
        modelRef: "   ",
      },
      sessionOverrides: {
        temperature: 0.8,
        topP: 0.95,
        maxTokens: 4096,
        reasoningEffort: "high",
      },
    });
    expect(resolveDto.folderDefaults?.temperature).toBeNull();
    expect(resolveDto.folderDefaults?.modelRef).toBeNull();
    expect(await validate(resolveDto)).toHaveLength(0);

    const badResolveDto = plainToInstance(ResolveAiDefaultsDto, {
      sessionOverrides: {
        temperature: 2.5,
        topP: 1.5,
        maxTokens: 16,
      },
    });
    const resolveErrors = await validate(badResolveDto);
    expect(resolveErrors.length).toBeGreaterThan(0);

    const badPrefsDto = plainToInstance(UpdateUserWorkbenchPrefDto, {
      pinnedPresetIds: Array.from({ length: 9 }, (_, i) =>
        makePresetUuid(i + 1),
      ),
    });
    const prefErrors = await validate(badPrefsDto);
    expect(prefErrors.length).toBeGreaterThan(0);

    const badProjectDto = plainToInstance(UpsertProjectAiDefaultsDto, {
      lockedFields: ["systemPromptAddendum"],
    });
    const projErrors = await validate(badProjectDto);
    expect(projErrors.length).toBeGreaterThan(0);
  });
});

describe("AiDefaultsCascadeController — Route Ordering & AuthZ Guard Metadata", () => {
  it("declares JwtAuthGuard, explicit @Roles on every route, zero @WriteGuard, and static routes before :projectId", () => {
    const basePath = Reflect.getMetadata(
      PATH_METADATA,
      AiDefaultsCascadeController,
    );
    expect(basePath).toBe("ai-defaults");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      AiDefaultsCascadeController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = AiDefaultsCascadeController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof AiDefaultsCascadeController] === "function",
    );

    const routes: Array<{ name: string; path: string; roles: UserRole[] }> = [];
    for (const name of methodNames) {
      const handler = proto[
        name as keyof AiDefaultsCascadeController
      ] as object;
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      const routeMethod = Reflect.getMetadata(METHOD_METADATA, handler);
      if (routePath === undefined || routeMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      expect(writeGuard).toBeUndefined();
      routes.push({ name, path: routePath, roles: roles! });
    }

    expect(routes).toHaveLength(5);

    // Static routes strictly precede parameterized :projectId routes
    const firstParamIdx = routes.findIndex((r) =>
      r.path.includes(":projectId"),
    );
    expect(firstParamIdx).toBe(3);
    const staticAfterParam = routes
      .slice(firstParamIdx)
      .filter((r) => !r.path.includes(":projectId"));
    expect(staticAfterParam).toEqual([]);

    // Exact role gates per endpoint
    const byName = new Map(routes.map((r) => [r.name, r.roles]));
    expect(byName.get("getMyWorkbenchPrefs")).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("upsertMyWorkbenchPrefs")).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("resolveCascade")).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("getProjectDefaults")).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("upsertProjectDefaults")).toEqual([UserRole.ADMIN]);
  });
});
