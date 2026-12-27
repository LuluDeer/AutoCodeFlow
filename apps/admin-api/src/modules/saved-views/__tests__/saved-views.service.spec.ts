// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 912 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "crypto";
import {
  getMetadataArgsStorage,
  type FindManyOptions,
  type FindOneOptions,
  type FindOptionsWhere,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddStepTagsAndSavedViews1790000000436 } from "../../../migrations/1790000000436-AddStepTagsAndSavedViews";
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { ProjectMember } from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  ListSavedViewsQueryDto,
  MAX_SAVED_VIEWS_PER_USER_PER_SURFACE,
  MAX_STEP_TAGS_PER_STEP,
  SearchStepTagsQueryDto,
} from "../dto/saved-views.dto";
import { AgentStepTag } from "../entities/agent-step-tag.entity";
import { SavedFilterView } from "../entities/saved-filter-view.entity";
import { SavedViewsController } from "../saved-views.controller";
import { SavedViewsService } from "../saved-views.service";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "ops-admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const ALICE: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const CHARLIE: AuthUser = {
  id: 30,
  username: "charlie",
  email: "charlie@example.com",
  role: UserRole.USER,
  isActive: true,
};

const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_ALICE = "11111111-1111-4111-8111-111111111111";
const SESSION_ALICE_2 = "22222222-2222-4222-8222-222222222222";
const SESSION_BOB_ASSIGNED_ALICE = "33333333-3333-4333-8333-333333333333";
const SESSION_CHARLIE = "44444444-4444-4444-8444-444444444444";
const SESSION_MISSING = "99999999-9999-4999-8999-999999999999";

function matchesWhereClause<T extends object>(
  row: T,
  clause: FindOptionsWhere<T> | undefined,
): boolean {
  if (!clause) return true;
  for (const [key, expected] of Object.entries(
    clause as Record<string, unknown>,
  )) {
    if (expected === undefined) continue;
    const actual = (row as Record<string, unknown>)[key];
    if (
      expected &&
      typeof expected === "object" &&
      "_type" in expected &&
      (expected as { _type?: unknown })._type === "in" &&
      "_value" in expected &&
      Array.isArray((expected as { _value?: unknown })._value)
    ) {
      const list = (expected as { _value: unknown[] })._value;
      if (!list.includes(actual)) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function matchesWhere<T extends object>(
  row: T,
  where: FindOptionsWhere<T> | FindOptionsWhere<T>[] | undefined,
): boolean {
  if (!where) return true;
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhereClause(row, clause));
  }
  return matchesWhereClause(row, where);
}

function cloneView(row: SavedFilterView): SavedFilterView {
  return {
    ...row,
    filtersJson: JSON.parse(JSON.stringify(row.filtersJson ?? {})) as Record<
      string,
      unknown
    >,
    sortJson: row.sortJson
      ? (JSON.parse(JSON.stringify(row.sortJson)) as Record<string, unknown>)
      : null,
    createdAt: new Date(row.createdAt.getTime()),
    updatedAt: new Date(row.updatedAt.getTime()),
  };
}

function cloneStepTag(row: AgentStepTag): AgentStepTag {
  return {
    ...row,
    createdAt: new Date(row.createdAt.getTime()),
  };
}

interface HarnessOptions {
  simulateStepTagInsertRaceOnce?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const viewsStore = new Map<string, SavedFilterView>();
  const stepTagsStore = new Map<string, AgentStepTag>();
  const sessionsStore = new Map<string, Partial<AgentSession>>();
  const memberships: ProjectMember[] = [];
  const auditLogs: AuditLogPayload[] = [];
  let simulateRace = Boolean(opts.simulateStepTagInsertRaceOnce);
  let tickMs = Date.parse("2026-12-01T00:00:00.000Z");

  const nextDate = (): Date => {
    tickMs += 1000;
    return new Date(tickMs);
  };

  // Seed default sessions
  sessionsStore.set(SESSION_ALICE, {
    id: SESSION_ALICE,
    createdBy: `user:${ALICE.username}`,
    assignedToUserId: null,
  });
  sessionsStore.set(SESSION_ALICE_2, {
    id: SESSION_ALICE_2,
    createdBy: `user:${ALICE.username}`,
    assignedToUserId: null,
  });
  sessionsStore.set(SESSION_BOB_ASSIGNED_ALICE, {
    id: SESSION_BOB_ASSIGNED_ALICE,
    createdBy: `user:${BOB.username}`,
    assignedToUserId: ALICE.id,
  });
  sessionsStore.set(SESSION_CHARLIE, {
    id: SESSION_CHARLIE,
    createdBy: `user:${CHARLIE.username}`,
    assignedToUserId: null,
  });

  const savedViewsRepo = {
    create(partial: Partial<SavedFilterView>): SavedFilterView {
      const now = nextDate();
      return {
        id: partial.id ?? randomUUID(),
        ownerUserId: partial.ownerUserId ?? 0,
        projectId: partial.projectId ?? null,
        scope: partial.scope ?? "private",
        surface: partial.surface ?? "workbench_sessions",
        name: partial.name ?? "",
        icon: partial.icon ?? null,
        filtersJson: partial.filtersJson ?? {},
        sortJson: partial.sortJson ?? null,
        pinned: partial.pinned ?? false,
        sortOrder: partial.sortOrder ?? 0,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    async save(entity: SavedFilterView): Promise<SavedFilterView> {
      const stored = cloneView({
        ...entity,
        id: entity.id || randomUUID(),
      });
      viewsStore.set(stored.id, stored);
      return cloneView(stored);
    },
    async find(
      options?: FindManyOptions<SavedFilterView>,
    ): Promise<SavedFilterView[]> {
      return [...viewsStore.values()]
        .filter((row) => matchesWhere(row, options?.where))
        .map(cloneView);
    },
    async findOne(
      options?: FindOneOptions<SavedFilterView>,
    ): Promise<SavedFilterView | null> {
      const found = [...viewsStore.values()].find((row) =>
        matchesWhere(row, options?.where),
      );
      return found ? cloneView(found) : null;
    },
    async count(options?: FindManyOptions<SavedFilterView>): Promise<number> {
      return [...viewsStore.values()].filter((row) =>
        matchesWhere(row, options?.where),
      ).length;
    },
    async delete(
      criteria: FindOptionsWhere<SavedFilterView>,
    ): Promise<{ affected: number }> {
      let affected = 0;
      for (const [id, row] of viewsStore.entries()) {
        if (matchesWhereClause(row, criteria)) {
          viewsStore.delete(id);
          affected += 1;
        }
      }
      return { affected };
    },
  } as unknown as Repository<SavedFilterView>;

  const stepTagsRepo = {
    create(partial: Partial<AgentStepTag>): AgentStepTag {
      const now = nextDate();
      return {
        id: partial.id ?? randomUUID(),
        sessionId: partial.sessionId ?? "",
        stepSeq: partial.stepSeq ?? 1,
        userId: partial.userId ?? 0,
        tag: partial.tag ?? "",
        color: partial.color ?? "blue",
        note: partial.note ?? null,
        createdAt: partial.createdAt ?? now,
      };
    },
    async insert(entity: AgentStepTag): Promise<void> {
      const duplicate = [...stepTagsStore.values()].find(
        (r) =>
          r.sessionId === entity.sessionId &&
          r.stepSeq === entity.stepSeq &&
          r.userId === entity.userId &&
          r.tag === entity.tag,
      );
      if (duplicate) {
        const err = new Error("duplicate key value violates unique constraint");
        (err as { code?: string }).code = "23505";
        throw err;
      }
      if (simulateRace) {
        simulateRace = false;
        // Another concurrent request inserts the row just before ours lands
        const raced = cloneStepTag({
          ...entity,
          id: randomUUID(),
          color: "gray",
          note: "raced-old-note",
        });
        stepTagsStore.set(raced.id, raced);
        const err = new Error("duplicate key value violates unique constraint");
        (err as { code?: string }).code = "23505";
        throw err;
      }
      const stored = cloneStepTag({ ...entity, id: entity.id || randomUUID() });
      stepTagsStore.set(stored.id, stored);
    },
    async update(
      criteria: FindOptionsWhere<AgentStepTag>,
      partial: Partial<AgentStepTag>,
    ): Promise<{ affected: number }> {
      let affected = 0;
      for (const [id, row] of stepTagsStore.entries()) {
        if (matchesWhereClause(row, criteria)) {
          stepTagsStore.set(id, cloneStepTag({ ...row, ...partial }));
          affected += 1;
        }
      }
      return { affected };
    },
    async find(
      options?: FindManyOptions<AgentStepTag>,
    ): Promise<AgentStepTag[]> {
      return [...stepTagsStore.values()]
        .filter((row) => matchesWhere(row, options?.where))
        .map(cloneStepTag);
    },
    async findOne(
      options?: FindOneOptions<AgentStepTag>,
    ): Promise<AgentStepTag | null> {
      const found = [...stepTagsStore.values()].find((row) =>
        matchesWhere(row, options?.where),
      );
      return found ? cloneStepTag(found) : null;
    },
    async delete(
      criteria: FindOptionsWhere<AgentStepTag>,
    ): Promise<{ affected: number }> {
      let affected = 0;
      for (const [id, row] of stepTagsStore.entries()) {
        if (matchesWhereClause(row, criteria)) {
          stepTagsStore.delete(id);
          affected += 1;
        }
      }
      return { affected };
    },
  } as unknown as Repository<AgentStepTag>;

  const sessionsRepo = {
    async findOne(
      options?: FindOneOptions<AgentSession>,
    ): Promise<Partial<AgentSession> | null> {
      const found = [...sessionsStore.values()].find((row) =>
        matchesWhere(
          row,
          options?.where as FindOptionsWhere<Partial<AgentSession>>,
        ),
      );
      return found ? { ...found } : null;
    },
    async find(
      options?: FindManyOptions<AgentSession>,
    ): Promise<Array<Partial<AgentSession>>> {
      return [...sessionsStore.values()]
        .filter((row) =>
          matchesWhere(
            row,
            options?.where as FindOptionsWhere<Partial<AgentSession>>,
          ),
        )
        .map((r) => ({ ...r }));
    },
  } as unknown as Repository<AgentSession>;

  const projectMembersRepo = {
    async findOne(
      options?: FindOneOptions<ProjectMember>,
    ): Promise<ProjectMember | null> {
      const found = memberships.find((row) =>
        matchesWhere(row, options?.where),
      );
      return found ? { ...found } : null;
    },
    async find(
      options?: FindManyOptions<ProjectMember>,
    ): Promise<ProjectMember[]> {
      return memberships
        .filter((row) => matchesWhere(row, options?.where))
        .map((row) => ({ ...row }));
    },
  } as unknown as Repository<ProjectMember>;

  const audit = {
    async log(payload: AuditLogPayload): Promise<void> {
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const service = new SavedViewsService(
    savedViewsRepo,
    stepTagsRepo,
    sessionsRepo,
    projectMembersRepo,
    audit,
  );

  const addMembership = (
    userId: number,
    projectId: string,
    role: ProjectMember["role"] = "editor",
  ) => {
    memberships.push({
      id: randomUUID(),
      userId,
      projectId,
      role,
      createdAt: new Date(),
    });
  };

  return {
    service,
    viewsStore,
    stepTagsStore,
    sessionsStore,
    memberships,
    auditLogs,
    addMembership,
  };
}

describe("Migration 1790000000436-AddStepTagsAndSavedViews — Symmetry & Schema Discipline", () => {
  it("up() creates saved_filter_views and agent_step_tags with integer user IDs and symmetric down()", async () => {
    const migration = new AddStepTagsAndSavedViews1790000000436();
    expect(migration.name).toBe("AddStepTagsAndSavedViews1790000000436");

    const upSql: string[] = [];
    const downSql: string[] = [];
    const upRunner = {
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as unknown as QueryRunner;
    const downRunner = {
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const upJoined = upSql.join("\n");
    const downJoined = downSql.join("\n");

    // Both tables created with IF NOT EXISTS, zero CONCURRENTLY
    expect(upJoined).toContain(
      `CREATE TABLE IF NOT EXISTS "saved_filter_views"`,
    );
    expect(upJoined).toContain(`CREATE TABLE IF NOT EXISTS "agent_step_tags"`);
    expect(upJoined).not.toMatch(/CONCURRENTLY/i);

    // users.id is INTEGER, never UUID
    expect(upJoined).toContain(`"owner_user_id" integer NOT NULL`);
    expect(upJoined).toContain(`"user_id" integer NOT NULL`);
    expect(upJoined).not.toMatch(/"owner_user_id"\s+uuid/i);
    expect(upJoined).not.toMatch(/"user_id"\s+uuid/i);

    // Unique index on (session_id, step_seq, user_id, tag)
    expect(upJoined).toContain(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_step_tags_session_step_user_tag"`,
    );
    expect(upJoined).toContain(
      `ON "agent_step_tags" ("session_id", "step_seq", "user_id", "tag")`,
    );

    // Extract every created index and table name and assert symmetric DROP in down()
    const createdIndexes = [
      ...upJoined.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);
    const droppedIndexes = [
      ...downJoined.matchAll(/DROP INDEX IF EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);

    expect(createdIndexes.length).toBeGreaterThanOrEqual(5);
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());

    const createdTables = [
      ...upJoined.matchAll(/CREATE TABLE IF NOT EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);
    const droppedTables = [
      ...downJoined.matchAll(/DROP TABLE IF EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);

    expect(createdTables).toEqual(["saved_filter_views", "agent_step_tags"]);
    expect(droppedTables).toEqual(["agent_step_tags", "saved_filter_views"]);
  });

  it("declares ZERO @Index or @Unique decorators on SavedFilterView and AgentStepTag entities", () => {
    const storage = getMetadataArgsStorage();
    const entityIndices = storage.indices.filter(
      (idx) => idx.target === SavedFilterView || idx.target === AgentStepTag,
    );
    const entityUniques = storage.uniques.filter(
      (uniq) => uniq.target === SavedFilterView || uniq.target === AgentStepTag,
    );

    expect(entityIndices).toEqual([]);
    expect(entityUniques).toEqual([]);
  });
});

describe("SavedViewsService — Saved Filter Views", () => {
  it("enforces cross-user private view isolation on list, patch, and delete", async () => {
    const { service } = createHarness();

    const alicePrivate = await service.createSavedView(ALICE, {
      surface: "workbench_sessions",
      name: "Alice Private Triage",
      scope: "private",
      filtersJson: { status: "waiting_input" },
    });

    // Alice sees her private view
    const aliceList = await service.listSavedViews(ALICE, {
      surface: "workbench_sessions",
    });
    expect(aliceList.total).toBe(1);
    expect(aliceList.items[0].id).toBe(alicePrivate.id);

    // Bob does NOT see Alice's private view
    const bobList = await service.listSavedViews(BOB, {
      surface: "workbench_sessions",
    });
    expect(bobList.total).toBe(0);
    expect(bobList.items).toEqual([]);

    // Even ADMIN does NOT see another user's private view in listSavedViews
    const adminList = await service.listSavedViews(ADMIN_USER, {
      surface: "workbench_sessions",
    });
    expect(adminList.total).toBe(0);

    // Cross-user mutation returns 404 (no existence leak)
    await expect(
      service.updateSavedView(BOB, alicePrivate.id, { name: "Hijacked" }),
    ).rejects.toThrow(NotFoundException);

    await expect(service.deleteSavedView(BOB, alicePrivate.id)).rejects.toThrow(
      NotFoundException,
    );

    // Owner can update & delete; ADMIN can also mutate
    const updatedByAdmin = await service.updateSavedView(
      ADMIN_USER,
      alicePrivate.id,
      { pinned: true },
    );
    expect(updatedByAdmin.pinned).toBe(true);

    const deletedByOwner = await service.deleteSavedView(
      ALICE,
      alicePrivate.id,
    );
    expect(deletedByOwner).toEqual({ deleted: true, id: alicePrivate.id });
  });

  it("enforces team view creation permissions, project visibility, and owner-only mutation", async () => {
    const { service, addMembership } = createHarness();

    // Non-member Alice cannot create global or project team views
    await expect(
      service.createSavedView(ALICE, {
        surface: "tasks",
        name: "Unauthorized Global Team View",
        scope: "team",
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.createSavedView(ALICE, {
        surface: "tasks",
        name: "Unauthorized Project Team View",
        scope: "team",
        projectId: PROJECT_A,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Grant Alice & Bob membership in PROJECT_A; Charlie is only in PROJECT_B
    addMembership(ALICE.id, PROJECT_A, "editor");
    addMembership(BOB.id, PROJECT_A, "viewer");
    addMembership(CHARLIE.id, PROJECT_B, "editor");

    // Alice creates a PROJECT_A team view
    const projATeam = await service.createSavedView(ALICE, {
      surface: "tasks",
      name: "Project A Failing Jobs",
      scope: "team",
      projectId: PROJECT_A,
      filtersJson: { status: "failed" },
    });

    // ADMIN creates a global team view (projectId = null)
    const globalTeam = await service.createSavedView(ADMIN_USER, {
      surface: "tasks",
      name: "Workspace Critical Tasks",
      scope: "team",
      pinned: true,
    });

    // Bob (member of PROJECT_A) sees globalTeam + projATeam
    const bobList = await service.listSavedViews(BOB, { surface: "tasks" });
    expect(bobList.items.map((v) => v.id)).toEqual([
      globalTeam.id,
      projATeam.id,
    ]);

    // Charlie (member of PROJECT_B only) sees ONLY globalTeam, NOT projATeam
    const charlieList = await service.listSavedViews(CHARLIE, {
      surface: "tasks",
    });
    expect(charlieList.items.map((v) => v.id)).toEqual([globalTeam.id]);

    // ADMIN sees all team views across projects
    const adminList = await service.listSavedViews(ADMIN_USER, {
      surface: "tasks",
    });
    expect(adminList.items.map((v) => v.id)).toEqual([
      globalTeam.id,
      projATeam.id,
    ]);

    // Bob can SEE projATeam but is not owner/admin -> 403 Forbidden on PATCH/DELETE
    await expect(
      service.updateSavedView(BOB, projATeam.id, { name: "Tampered" }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.deleteSavedView(BOB, projATeam.id)).rejects.toThrow(
      ForbiddenException,
    );

    // Charlie CANNOT see projATeam -> 404 NotFound on PATCH/DELETE (no existence leak)
    await expect(
      service.updateSavedView(CHARLIE, projATeam.id, { name: "Probe" }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.deleteSavedView(CHARLIE, projATeam.id),
    ).rejects.toThrow(NotFoundException);

    // Alice cannot move her view into PROJECT_B (not a member)
    await expect(
      service.updateSavedView(ALICE, projATeam.id, { projectId: PROJECT_B }),
    ).rejects.toThrow(ForbiddenException);
  });

  it("sorts views by pinned DESC, sortOrder ASC, updatedAt DESC", async () => {
    const { service, viewsStore } = createHarness();

    const vUnpinnedOlder = await service.createSavedView(ALICE, {
      surface: "executions",
      name: "Unpinned Older",
      pinned: false,
      sortOrder: 1,
    });
    const vUnpinnedNewer = await service.createSavedView(ALICE, {
      surface: "executions",
      name: "Unpinned Newer",
      pinned: false,
      sortOrder: 1,
    });
    const vUnpinnedFirstOrder = await service.createSavedView(ALICE, {
      surface: "executions",
      name: "Unpinned SortOrder 0",
      pinned: false,
      sortOrder: 0,
    });
    const vPinnedSecond = await service.createSavedView(ALICE, {
      surface: "executions",
      name: "Pinned Order 5",
      pinned: true,
      sortOrder: 5,
    });
    const vPinnedFirst = await service.createSavedView(ALICE, {
      surface: "executions",
      name: "Pinned Order 1",
      pinned: true,
      sortOrder: 1,
    });

    // Ensure deterministic updatedAt timestamps for the sortOrder=1 tie
    viewsStore.get(vUnpinnedOlder.id)!.updatedAt = new Date(
      "2026-12-01T01:00:00.000Z",
    );
    viewsStore.get(vUnpinnedNewer.id)!.updatedAt = new Date(
      "2026-12-01T02:00:00.000Z",
    );

    const list = await service.listSavedViews(ALICE, { surface: "executions" });
    expect(list.items.map((v) => v.id)).toEqual([
      vPinnedFirst.id,
      vPinnedSecond.id,
      vUnpinnedFirstOrder.id,
      vUnpinnedNewer.id,
      vUnpinnedOlder.id,
    ]);
  });

  it("enforces max 50 saved views per user per surface while allowing views on other surfaces", async () => {
    const { service } = createHarness();

    for (let i = 0; i < MAX_SAVED_VIEWS_PER_USER_PER_SURFACE; i += 1) {
      await service.createSavedView(ALICE, {
        surface: "approvals",
        name: `Approval View ${i + 1}`,
      });
    }

    await expect(
      service.createSavedView(ALICE, {
        surface: "approvals",
        name: "Approval View 51",
      }),
    ).rejects.toThrow(BadRequestException);

    // Another surface is counted independently
    const otherSurface = await service.createSavedView(ALICE, {
      surface: "agent_sessions",
      name: "Agent Sessions View 1",
    });
    expect(otherSurface.surface).toBe("agent_sessions");
  });

  it("sanitizes name, filtersJson, and sortJson (strips prototype keys and scrubs secrets)", async () => {
    const { service } = createHarness();

    const maliciousFilters = JSON.parse(
      `{"__proto__":{"polluted":true},"constructor":{"bad":1},"q":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevalue1234567890","apiKey":"sk-1234567890abcdefghijklmnop123456","nested":{"password":"password=superSecretPass99"}}`,
    ) as Record<string, unknown>;

    const created = await service.createSavedView(ALICE, {
      surface: "agent_sessions",
      name: "  Auth debug\x00 sk-1234567890abcdefghijklmnop123456  ",
      icon: "shield",
      filtersJson: maliciousFilters,
      sortJson: {
        field: "updatedAt",
        note: "sk-1234567890abcdefghijklmnop123456",
      },
    });

    expect(created.name).not.toContain("sk-1234567890");
    expect(created.name).not.toContain("\x00");
    expect(created.name).toContain("[REDACTED]");

    expect(
      Object.prototype.hasOwnProperty.call(created.filtersJson, "__proto__"),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(created.filtersJson, "constructor"),
    ).toBe(false);
    expect(String(created.filtersJson.q)).not.toContain("eyJhbGciOiJIUzI1Ni");
    expect(String(created.filtersJson.apiKey)).toContain("[REDACTED]");
    expect(
      String((created.filtersJson.nested as Record<string, unknown>).password),
    ).not.toContain("superSecretPass99");
    expect(String(created.sortJson?.note)).toContain("[REDACTED]");

    // Rejects unsafe icon containing HTML delimiters
    await expect(
      service.createSavedView(ALICE, {
        surface: "agent_sessions",
        name: "Bad icon",
        icon: "<script>",
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("SavedViewsService — Step-Level Evidence Tagging Engine", () => {
  it("verifies session read access via assertAgentSessionAccess (owner, assigned collaborator, ADMIN vs unauthorized)", async () => {
    const { service } = createHarness();

    // Owner (Alice) can tag her own session
    const ownTag = await service.upsertStepTag(ALICE, SESSION_ALICE, 2, {
      tag: "root-cause",
      color: "red",
      note: "Found failing SQL query",
    });
    expect(ownTag.sessionId).toBe(SESSION_ALICE);
    expect(ownTag.stepSeq).toBe(2);
    expect(ownTag.userId).toBe(ALICE.id);

    // Assigned collaborator (Alice assigned on Bob's session) has read access and can tag
    const collabTag = await service.upsertStepTag(
      ALICE,
      SESSION_BOB_ASSIGNED_ALICE,
      1,
      { tag: "handoff-checked" },
    );
    expect(collabTag.color).toBe("blue");

    // ADMIN can tag any existing session
    const adminTag = await service.upsertStepTag(
      ADMIN_USER,
      SESSION_CHARLIE,
      1,
      { tag: "audit-verified" },
    );
    expect(adminTag.userId).toBe(ADMIN_USER.id);

    // Unauthorized user (Alice on Charlie's session) gets AGENT_SESSION_NOT_FOUND (404)
    await expect(
      service.listSessionStepTags(ALICE, SESSION_CHARLIE),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.listSessionStepTags(ALICE, SESSION_CHARLIE),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.upsertStepTag(ALICE, SESSION_CHARLIE, 1, { tag: "probe" }),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.deleteStepTag(ALICE, SESSION_CHARLIE, 1, "audit-verified"),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // Non-existent session also returns AGENT_SESSION_NOT_FOUND
    await expect(
      service.listSessionStepTags(ADMIN_USER, SESSION_MISSING),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });

  it("supports idempotent upsert/dedup, concurrent 23505 race recovery, and enforces max 10 tags per step", async () => {
    const { service, stepTagsStore } = createHarness({
      simulateStepTagInsertRaceOnce: true,
    });

    // First insert triggers simulated 23505 race and recovers cleanly via update
    const raced = await service.upsertStepTag(ALICE, SESSION_ALICE, 3, {
      tag: "evidence-1",
      color: "orange",
      note: "initial-note",
    });
    expect(raced.color).toBe("orange");
    expect(raced.note).toBe("initial-note");
    expect(stepTagsStore.size).toBe(1);

    // Re-upserting same (sessionId, stepSeq, userId, tag) updates in-place (dedup)
    const updatedColorOnly = await service.upsertStepTag(
      ALICE,
      SESSION_ALICE,
      3,
      { tag: "evidence-1", color: "green" },
    );
    expect(updatedColorOnly.id).toBe(raced.id);
    expect(updatedColorOnly.color).toBe("green");
    expect(updatedColorOnly.note).toBe("initial-note"); // preserved when omitted
    expect(stepTagsStore.size).toBe(1);

    // Clearing note explicitly with null
    const clearedNote = await service.upsertStepTag(ALICE, SESSION_ALICE, 3, {
      tag: "evidence-1",
      note: null,
    });
    expect(clearedNote.note).toBeNull();
    expect(clearedNote.color).toBe("green"); // preserved when omitted

    // Add 9 more distinct tags to reach MAX_STEP_TAGS_PER_STEP (10)
    for (let i = 2; i <= MAX_STEP_TAGS_PER_STEP; i += 1) {
      await service.upsertStepTag(ALICE, SESSION_ALICE, 3, {
        tag: `evidence-${i}`,
      });
    }

    // 11th distinct tag on the same step fails with 400 BadRequestException
    await expect(
      service.upsertStepTag(ALICE, SESSION_ALICE, 3, {
        tag: "evidence-11",
      }),
    ).rejects.toThrow(BadRequestException);

    // Updating an existing tag while already at 10 tags still succeeds
    const stillUpdatable = await service.upsertStepTag(
      ALICE,
      SESSION_ALICE,
      3,
      { tag: "evidence-10", color: "#2563eb" },
    );
    expect(stillUpdatable.color).toBe("#2563eb");

    // A different stepSeq in the same session has its own 10-tag budget
    const nextStep = await service.upsertStepTag(ALICE, SESSION_ALICE, 4, {
      tag: "evidence-11",
    });
    expect(nextStep.stepSeq).toBe(4);
  });

  it("scrubs secrets from step tag notes and tags via sanitizeSecrets", async () => {
    const { service } = createHarness();

    const tagged = await service.upsertStepTag(ALICE, SESSION_ALICE, 1, {
      tag: "secret-leak-check",
      color: "red",
      note: "Observed leaked Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSJ9.abcdef1234567890 and sk-9876543210abcdefghijklmnopqrstuv",
    });

    expect(tagged.note).not.toBeNull();
    expect(tagged.note).not.toContain("eyJhbGciOiJIUzI1Ni");
    expect(tagged.note).not.toContain("sk-9876543210");
    expect(tagged.note).toContain("[REDACTED");

    // Rejects unsafe color injection
    await expect(
      service.upsertStepTag(ALICE, SESSION_ALICE, 1, {
        tag: "bad-color",
        color: "red;background:url(x)",
      }),
    ).rejects.toThrow(BadRequestException);

    // Rejects non-positive stepSeq
    await expect(
      service.upsertStepTag(ALICE, SESSION_ALICE, 0, { tag: "invalid-seq" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("searches caller's tagged steps across readable sessions with tagCatalog and isolates cross-user/revoked sessions", async () => {
    const { service, sessionsStore } = createHarness();

    await service.upsertStepTag(ALICE, SESSION_ALICE, 1, {
      tag: "root-cause",
      color: "red",
      note: "First incident step",
    });
    await service.upsertStepTag(ALICE, SESSION_ALICE, 2, {
      tag: "remediation",
      color: "green",
    });
    await service.upsertStepTag(ALICE, SESSION_ALICE_2, 5, {
      tag: "root-cause",
      color: "red",
    });
    await service.upsertStepTag(ALICE, SESSION_BOB_ASSIGNED_ALICE, 2, {
      tag: "handoff",
      color: "purple",
    });
    // Bob tags his own session — must never appear in Alice's search
    await service.upsertStepTag(BOB, SESSION_BOB_ASSIGNED_ALICE, 2, {
      tag: "root-cause",
      color: "gold",
    });

    // Search all for Alice
    const allAlice = await service.searchStepTags(ALICE);
    expect(allAlice.items).toHaveLength(4);
    expect(allAlice.items.every((i) => i.userId === ALICE.id)).toBe(true);
    expect(allAlice.tagCatalog).toEqual([
      { tag: "root-cause", count: 2 },
      { tag: "handoff", count: 1 },
      { tag: "remediation", count: 1 },
    ]);

    // Filter by tag keeps full tagCatalog across caller's readable sessions
    const filteredByTag = await service.searchStepTags(ALICE, {
      tag: "root-cause",
    });
    expect(filteredByTag.items).toHaveLength(2);
    expect(filteredByTag.items.every((i) => i.tag === "root-cause")).toBe(true);
    expect(filteredByTag.tagCatalog).toHaveLength(3);

    // Filter by sessionId
    const filteredBySession = await service.searchStepTags(ALICE, {
      sessionId: SESSION_ALICE,
    });
    expect(filteredBySession.items).toHaveLength(2);
    expect(
      filteredBySession.items.every((i) => i.sessionId === SESSION_ALICE),
    ).toBe(true);

    // Revoke Alice's collaborator assignment on Bob's session -> immediately hidden from search & catalog
    sessionsStore.get(SESSION_BOB_ASSIGNED_ALICE)!.assignedToUserId = null;
    const afterRevoke = await service.searchStepTags(ALICE);
    expect(afterRevoke.items).toHaveLength(3);
    expect(
      afterRevoke.items.some((i) => i.sessionId === SESSION_BOB_ASSIGNED_ALICE),
    ).toBe(false);
    expect(afterRevoke.tagCatalog.some((c) => c.tag === "handoff")).toBe(false);

    // Delete a tag and verify 404 on repeat delete
    const delRes = await service.deleteStepTag(
      ALICE,
      SESSION_ALICE,
      1,
      "root-cause",
    );
    expect(delRes).toEqual({ deleted: true });

    await expect(
      service.deleteStepTag(ALICE, SESSION_ALICE, 1, "root-cause"),
    ).rejects.toThrow(NotFoundException);

    const sessionTags = await service.listSessionStepTags(ALICE, SESSION_ALICE);
    expect(sessionTags.sessionId).toBe(SESSION_ALICE);
    expect(sessionTags.items.map((i) => i.tag)).toEqual(["remediation"]);
  });
});

describe("SavedViewsController — Route Ordering, AuthZ Metadata & Query DTOs", () => {
  it("declares JwtAuthGuard, @Roles(ADMIN, USER) on class & every handler, zero @WriteGuard, and static routes strictly before :id", () => {
    const basePath = Reflect.getMetadata(PATH_METADATA, SavedViewsController);
    expect(basePath).toBe("saved-views");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      SavedViewsController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      SavedViewsController,
    ) as UserRole[];
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    const proto = SavedViewsController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof SavedViewsController] === "function",
    );

    const routes: Array<{ name: string; path: string; roles: UserRole[] }> = [];
    for (const name of methodNames) {
      const handler = proto[name as keyof SavedViewsController] as object;
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      const routeMethod = Reflect.getMetadata(METHOD_METADATA, handler);
      if (routePath === undefined || routeMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(writeGuard).toBeUndefined();
      routes.push({ name, path: routePath, roles: roles! });
    }

    expect(routes).toHaveLength(8);

    // Every non-:id route (static & step-tags/*) must precede :id routes
    const firstIdIndex = routes.findIndex((r) => r.path === ":id");
    expect(firstIdIndex).toBe(6);

    const nonIdAfterId = routes
      .slice(firstIdIndex)
      .filter((r) => r.path !== ":id");
    expect(nonIdAfterId).toEqual([]);

    // Specifically verify step-tags/search precedes both step-tags/sessions/:sessionId and :id
    const searchIndex = routes.findIndex((r) => r.path === "step-tags/search");
    const sessionTagsIndex = routes.findIndex(
      (r) => r.path === "step-tags/sessions/:sessionId",
    );
    expect(searchIndex).toBeGreaterThanOrEqual(0);
    expect(searchIndex).toBeLessThan(sessionTagsIndex);
    expect(sessionTagsIndex).toBeLessThan(firstIdIndex);
  });

  it("tolerates empty query string params cleanly via DTO transforms", async () => {
    const listDto = plainToInstance(ListSavedViewsQueryDto, {
      surface: "",
      projectId: "  ",
      scope: "",
    });
    expect(await validate(listDto)).toEqual([]);
    expect(listDto.surface).toBeUndefined();
    expect(listDto.projectId).toBeUndefined();
    expect(listDto.scope).toBeUndefined();

    const searchDto = plainToInstance(SearchStepTagsQueryDto, {
      tag: "",
      sessionId: "",
      limit: "25",
    });
    expect(await validate(searchDto)).toEqual([]);
    expect(searchDto.tag).toBeUndefined();
    expect(searchDto.sessionId).toBeUndefined();
    expect(searchDto.limit).toBe(25);
  });
});
