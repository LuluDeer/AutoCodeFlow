// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1009 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { createHash, randomUUID } from "node:crypto";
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
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import { AddIncidentWarRooms1790000000438 } from "../../../migrations/1790000000438-AddIncidentWarRooms";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type {
  ProjectMember,
  ProjectRole,
} from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateIncidentWarRoomDto,
  CreateIncidentWarRoomEventDto,
  INCIDENT_POSTMORTEM_SCHEMA_VERSION,
  ListIncidentWarRoomsQueryDto,
} from "../dto/incident-war-room.dto";
import { IncidentWarRoomEvent } from "../entities/incident-war-room-event.entity";
import { IncidentWarRoom } from "../entities/incident-war-room.entity";
import { IncidentWarRoomController } from "../incident-war-room.controller";
import {
  INCIDENT_WAR_ROOM_AUDIT_RESOURCE,
  INCIDENT_WAR_ROOM_CREATE_AUDIT_ACTION,
  INCIDENT_WAR_ROOM_POSTMORTEM_EXPORT_AUDIT_ACTION,
  INCIDENT_WAR_ROOM_UPDATE_AUDIT_ACTION,
  IncidentWarRoomService,
} from "../incident-war-room.service";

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

const ALICE_API_KEY: ApiKeyUser = {
  type: "apiKey",
  userId: ALICE.id,
  keyPrefix: "acf_test12",
  apiKeyId: 101,
  scope: "trigger",
};

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EXEC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_1 = "22222222-2222-4222-8222-222222222222";
const ORCH_RUN_1 = "33333333-3333-4333-8333-333333333333";
const SOP_1 = "44444444-4444-4444-8444-444444444444";
const EMP_1 = "66666666-6666-4666-8666-666666666666";
const MISSING_ROOM_ID = "99999999-9999-4999-8999-999999999999";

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
      "_type" in (expected as Record<string, unknown>) &&
      (expected as { _type: string })._type === "in" &&
      Array.isArray((expected as { _value?: unknown[] })._value)
    ) {
      if (!(expected as { _value: unknown[] })._value.includes(actual)) {
        return false;
      }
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

function cloneRoom(row: IncidentWarRoom): IncidentWarRoom {
  return {
    ...row,
    linkedExecutionIds: [...(row.linkedExecutionIds ?? [])],
    linkedSessionIds: [...(row.linkedSessionIds ?? [])],
    linkedOrchestrationRunIds: [...(row.linkedOrchestrationRunIds ?? [])],
    linkedSopIds: [...(row.linkedSopIds ?? [])],
    participatingEmployeeIds: [...(row.participatingEmployeeIds ?? [])],
    actionItems: (row.actionItems ?? []).map((item) => ({ ...item })),
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt.getTime()) : null,
    createdAt: new Date(row.createdAt.getTime()),
    updatedAt: new Date(row.updatedAt.getTime()),
  };
}

function cloneEvent(row: IncidentWarRoomEvent): IncidentWarRoomEvent {
  return {
    ...row,
    occurredAt: new Date(row.occurredAt.getTime()),
    createdAt: new Date(row.createdAt.getTime()),
  };
}

interface HarnessOptions {
  auditThrows?: boolean;
  projectMembersThrows?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const roomsStore = new Map<string, IncidentWarRoom>();
  const eventsStore = new Map<string, IncidentWarRoomEvent>();
  const memberships: ProjectMember[] = [];
  const auditLogs: AuditLogPayload[] = [];
  const roomUpdateCalls: Array<{
    criteria: FindOptionsWhere<IncidentWarRoom>;
    partial: Partial<IncidentWarRoom>;
  }> = [];
  const roomFindCalls: Array<FindManyOptions<IncidentWarRoom> | undefined> = [];
  const roomFindAndCountCalls: Array<
    FindManyOptions<IncidentWarRoom> | undefined
  > = [];
  let roomSaveCount = 0;

  let clockMs = Date.parse("2026-12-27T01:00:00.000Z");
  const nextDate = (): Date => {
    clockMs += 1000;
    return new Date(clockMs);
  };

  const warRoomsRepo = {
    create: (partial: Partial<IncidentWarRoom>): IncidentWarRoom => {
      const now = nextDate();
      return {
        id: partial.id ?? randomUUID(),
        projectId: partial.projectId ?? null,
        title: partial.title ?? "",
        severity: partial.severity ?? "SEV2",
        status: partial.status ?? "open",
        summary: partial.summary ?? "",
        leadUserId: partial.leadUserId ?? null,
        linkedExecutionIds: partial.linkedExecutionIds ?? [],
        linkedSessionIds: partial.linkedSessionIds ?? [],
        linkedOrchestrationRunIds: partial.linkedOrchestrationRunIds ?? [],
        linkedSopIds: partial.linkedSopIds ?? [],
        participatingEmployeeIds: partial.participatingEmployeeIds ?? [],
        actionItems: partial.actionItems ?? [],
        createdBy: partial.createdBy ?? null,
        resolvedAt: partial.resolvedAt ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    save: async (entity: IncidentWarRoom): Promise<IncidentWarRoom> => {
      roomSaveCount += 1;
      const saved = cloneRoom(entity);
      roomsStore.set(saved.id, saved);
      return cloneRoom(saved);
    },
    find: async (
      options?: FindManyOptions<IncidentWarRoom>,
    ): Promise<IncidentWarRoom[]> => {
      roomFindCalls.push(options);
      const where = options?.where as
        | FindOptionsWhere<IncidentWarRoom>
        | FindOptionsWhere<IncidentWarRoom>[]
        | undefined;
      return [...roomsStore.values()]
        .filter((row) => matchesWhere(row, where))
        .map(cloneRoom);
    },
    findAndCount: async (
      options?: FindManyOptions<IncidentWarRoom>,
    ): Promise<[IncidentWarRoom[], number]> => {
      roomFindAndCountCalls.push(options);
      const where = options?.where as
        | FindOptionsWhere<IncidentWarRoom>
        | FindOptionsWhere<IncidentWarRoom>[]
        | undefined;
      const matched = [...roomsStore.values()]
        .filter((row) => matchesWhere(row, where))
        .sort((a, b) => {
          const updDiff = b.updatedAt.getTime() - a.updatedAt.getTime();
          if (updDiff !== 0) return updDiff;
          const createdDiff = b.createdAt.getTime() - a.createdAt.getTime();
          if (createdDiff !== 0) return createdDiff;
          return String(b.id).localeCompare(String(a.id));
        });
      const total = matched.length;
      const limited =
        typeof options?.take === "number"
          ? matched.slice(0, options.take)
          : matched;
      return [limited.map(cloneRoom), total];
    },
    findOne: async (
      options: FindOneOptions<IncidentWarRoom>,
    ): Promise<IncidentWarRoom | null> => {
      const where = options?.where as
        | FindOptionsWhere<IncidentWarRoom>
        | FindOptionsWhere<IncidentWarRoom>[]
        | undefined;
      for (const row of roomsStore.values()) {
        if (matchesWhere(row, where)) return cloneRoom(row);
      }
      return null;
    },
    update: async (
      criteria: FindOptionsWhere<IncidentWarRoom>,
      partial: Partial<IncidentWarRoom>,
    ) => {
      roomUpdateCalls.push({
        criteria: { ...criteria },
        partial: { ...partial },
      });
      let affected = 0;
      for (const [id, row] of roomsStore.entries()) {
        if (matchesWhere(row, criteria)) {
          roomsStore.set(
            id,
            cloneRoom({
              ...row,
              ...partial,
              updatedAt: partial.updatedAt ?? nextDate(),
            }),
          );
          affected += 1;
        }
      }
      return { affected };
    },
  } as unknown as Repository<IncidentWarRoom>;

  const eventsRepo = {
    create: (partial: Partial<IncidentWarRoomEvent>): IncidentWarRoomEvent => {
      const now = nextDate();
      return {
        id: partial.id ?? randomUUID(),
        warRoomId: partial.warRoomId ?? "",
        eventKind: partial.eventKind ?? "note",
        title: partial.title ?? "",
        detail: partial.detail ?? "",
        sourceRef: partial.sourceRef ?? null,
        actorUserId: partial.actorUserId ?? null,
        actorEmployeeId: partial.actorEmployeeId ?? null,
        occurredAt: partial.occurredAt ?? now,
        createdAt: partial.createdAt ?? now,
      };
    },
    save: async (
      entity: IncidentWarRoomEvent,
    ): Promise<IncidentWarRoomEvent> => {
      const saved = cloneEvent(entity);
      eventsStore.set(saved.id, saved);
      return cloneEvent(saved);
    },
    find: async (
      options?: FindManyOptions<IncidentWarRoomEvent>,
    ): Promise<IncidentWarRoomEvent[]> => {
      const where = options?.where as
        | FindOptionsWhere<IncidentWarRoomEvent>
        | FindOptionsWhere<IncidentWarRoomEvent>[]
        | undefined;
      return [...eventsStore.values()]
        .filter((row) => matchesWhere(row, where))
        .map(cloneEvent);
    },
  } as unknown as Repository<IncidentWarRoomEvent>;

  const projectMembersRepo = {
    findOne: async (
      options: FindOneOptions<ProjectMember>,
    ): Promise<ProjectMember | null> => {
      if (opts.projectMembersThrows) {
        throw new Error(
          "DB connection error with password=SuperSecretDbPass99",
        );
      }
      const where = options?.where as FindOptionsWhere<ProjectMember>;
      return memberships.find((m) => matchesWhere(m, where)) ?? null;
    },
    find: async (
      options?: FindManyOptions<ProjectMember>,
    ): Promise<ProjectMember[]> => {
      if (opts.projectMembersThrows) {
        throw new Error("DB connection failed for project_members");
      }
      const where = options?.where as FindOptionsWhere<ProjectMember>;
      return memberships.filter((m) => matchesWhere(m, where));
    },
  } as unknown as Repository<ProjectMember>;

  const auditService = {
    log: async (payload: AuditLogPayload): Promise<void> => {
      if (opts.auditThrows) {
        throw new Error("audit_logs unavailable");
      }
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const service = new IncidentWarRoomService(
    warRoomsRepo,
    eventsRepo,
    projectMembersRepo,
    auditService,
  );

  const addMembership = (
    projectId: string,
    userId: number,
    role: ProjectRole = "editor",
  ) => {
    memberships.push({
      id: randomUUID(),
      projectId,
      userId,
      role,
      createdAt: nextDate(),
    });
  };

  return {
    service,
    roomsStore,
    eventsStore,
    auditLogs,
    roomUpdateCalls,
    roomFindCalls,
    roomFindAndCountCalls,
    getRoomSaveCount: () => roomSaveCount,
    addMembership,
  };
}

describe("Migration 1790000000438-AddIncidentWarRooms — Symmetry & Schema Discipline", () => {
  it("up() creates incident_war_rooms and incident_war_room_events with integer user IDs, FK CASCADE, and symmetric down()", async () => {
    const migration = new AddIncidentWarRooms1790000000438();
    expect(migration.name).toBe("AddIncidentWarRooms1790000000438");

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

    expect(upJoined).toContain(
      `CREATE TABLE IF NOT EXISTS "incident_war_rooms"`,
    );
    expect(upJoined).toContain(
      `CREATE TABLE IF NOT EXISTS "incident_war_room_events"`,
    );
    expect(upJoined).not.toMatch(/CONCURRENTLY/i);

    // users.id is INTEGER (SERIAL), never UUID
    expect(upJoined).toContain(`"lead_user_id" integer NULL`);
    expect(upJoined).toContain(`"created_by" integer NULL`);
    expect(upJoined).toContain(`"actor_user_id" integer NULL`);
    expect(upJoined).not.toMatch(/"lead_user_id"\s+uuid/i);
    expect(upJoined).not.toMatch(/"created_by"\s+uuid/i);
    expect(upJoined).not.toMatch(/"actor_user_id"\s+uuid/i);

    // Foreign key ON DELETE CASCADE
    expect(upJoined).toContain(
      `REFERENCES "incident_war_rooms" ("id") ON DELETE CASCADE`,
    );

    // Symmetric index & table drops in reverse order
    const createdIndexes = [
      ...upJoined.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);
    const droppedIndexes = [
      ...downJoined.matchAll(/DROP INDEX IF EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);

    expect(createdIndexes.length).toBeGreaterThanOrEqual(6);
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());

    const createdTables = [
      ...upJoined.matchAll(/CREATE TABLE IF NOT EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);
    const droppedTables = [
      ...downJoined.matchAll(/DROP TABLE IF EXISTS "([^"]+)"/g),
    ].map((m) => m[1]);

    expect(createdTables).toEqual([
      "incident_war_rooms",
      "incident_war_room_events",
    ]);
    expect(droppedTables).toEqual([
      "incident_war_room_events",
      "incident_war_rooms",
    ]);
  });

  it("declares ZERO @Index or @Unique decorators on IncidentWarRoom and IncidentWarRoomEvent entities", () => {
    const storage = getMetadataArgsStorage();
    const entityIndices = storage.indices.filter(
      (idx) =>
        idx.target === IncidentWarRoom || idx.target === IncidentWarRoomEvent,
    );
    const entityUniques = storage.uniques.filter(
      (uniq) =>
        uniq.target === IncidentWarRoom || uniq.target === IncidentWarRoomEvent,
    );

    expect(entityIndices).toEqual([]);
    expect(entityUniques).toEqual([]);
  });
});

describe("IncidentWarRoomService — RBAC, Project Isolation & Ownership", () => {
  it("isolates unscoped war rooms from unrelated users while allowing creator, lead, and ADMIN", async () => {
    const { service } = createHarness();

    const created = await service.createWarRoom(ALICE, {
      title: "Redis failover stall",
      severity: "SEV1",
      leadUserId: BOB.id,
      summary: "Primary failover stalled in eu-west cluster.",
    });

    // Creator Alice, lead Bob, and ADMIN can list and inspect
    expect((await service.listWarRooms(ALICE)).total).toBe(1);
    expect((await service.listWarRooms(BOB)).total).toBe(1);
    expect((await service.listWarRooms(ADMIN_USER)).total).toBe(1);

    // Unrelated user Charlie sees nothing and gets 404 (no existence leak)
    expect((await service.listWarRooms(CHARLIE)).total).toBe(0);
    await expect(service.getWarRoomDetail(CHARLIE, created.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      service.updateWarRoom(CHARLIE, created.id, { status: "mitigating" }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.appendEvent(CHARLIE, created.id, {
        eventKind: "note",
        title: "Unauthorized probe",
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.generatePostmortem(CHARLIE, created.id),
    ).rejects.toThrow(NotFoundException);
  });

  it("enforces project membership on read, editor/admin role on create/appendEvent (viewer gets 403), and creator/lead/ADMIN on PATCH", async () => {
    const { service, addMembership } = createHarness();
    addMembership(PROJECT_A, ALICE.id, "editor");
    addMembership(PROJECT_A, BOB.id, "viewer");

    // Non-member Charlie cannot create a war room inside PROJECT_A
    await expect(
      service.createWarRoom(CHARLIE, {
        title: "Unauthorized project incident",
        projectId: PROJECT_A,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Read-only project viewer Bob cannot open a project-scoped war room (403)
    await expect(
      service.createWarRoom(BOB, {
        title: "Viewer attempted war room",
        projectId: PROJECT_A,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Editor Alice opens a project-scoped war room (lead defaults to Alice)
    const roomA = await service.createWarRoom(ALICE, {
      title: "Payment webhook queue saturation",
      severity: "SEV1",
      projectId: PROJECT_A,
    });
    expect(roomA.leadUserId).toBe(ALICE.id);
    expect(roomA.createdBy).toBe(ALICE.id);

    // ADMIN opens a war room in PROJECT_B
    const roomB = await service.createWarRoom(ADMIN_USER, {
      title: "Scheduler leader election flap",
      severity: "SEV2",
      projectId: PROJECT_B,
    });

    // Bob (viewer of PROJECT_A only) sees roomA, NOT roomB
    const bobList = await service.listWarRooms(BOB);
    expect(bobList.total).toBe(1);
    expect(bobList.items[0].id).toBe(roomA.id);

    // Bob (viewer) retains read access on detail and postmortem export
    const bobDetail = await service.getWarRoomDetail(BOB, roomA.id);
    expect(bobDetail.id).toBe(roomA.id);

    const bobExport = await service.generatePostmortem(BOB, roomA.id);
    expect(bobExport.warRoomId).toBe(roomA.id);

    // Bob (viewer) gets 403 Forbidden on mutations: appendEvent AND updateWarRoom
    await expect(
      service.appendEvent(BOB, roomA.id, {
        eventKind: "triage",
        title: "Viewer attempted timeline write",
        detail: "Read-only viewer must not mutate timeline.",
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.updateWarRoom(BOB, roomA.id, { status: "mitigating" }),
    ).rejects.toThrow(ForbiddenException);

    // Project editor Charlie CAN append timeline events even without being creator/lead
    addMembership(PROJECT_A, CHARLIE.id, "editor");
    const editorEvent = await service.appendEvent(CHARLIE, roomA.id, {
      eventKind: "triage",
      title: "Confirmed queue backlog on shard 3",
      detail: "Depth exceeded 12,000 messages.",
    });
    expect(editorEvent.actorUserId).toBe(CHARLIE.id);

    // Alice transfers lead to Bob -> Bob (as leadUserId) can now appendEvent AND PATCH
    await service.updateWarRoom(ALICE, roomA.id, { leadUserId: BOB.id });
    const bobLeadEvent = await service.appendEvent(BOB, roomA.id, {
      eventKind: "mitigation",
      title: "Scaled worker pool as assigned lead",
    });
    expect(bobLeadEvent.actorUserId).toBe(BOB.id);

    const patchedByNewLead = await service.updateWarRoom(BOB, roomA.id, {
      status: "mitigating",
      statusNote: "Scaled worker replicas from 4 to 12.",
    });
    expect(patchedByNewLead.status).toBe("mitigating");

    // ADMIN can access and mutate roomA and roomB
    expect((await service.listWarRooms(ADMIN_USER)).total).toBe(2);
    expect((await service.getWarRoomDetail(ADMIN_USER, roomB.id)).id).toBe(
      roomB.id,
    );
  });

  it("pushes ordering, bounded take, and SQL visibility clauses into findAndCount in listWarRooms", async () => {
    const { service, addMembership, roomFindCalls, roomFindAndCountCalls } =
      createHarness();
    addMembership(PROJECT_A, ALICE.id, "editor");
    addMembership(PROJECT_A, BOB.id, "viewer");

    const r1 = await service.createWarRoom(ALICE, {
      title: "Room 1",
      projectId: PROJECT_A,
    });
    const r2 = await service.createWarRoom(ALICE, {
      title: "Room 2",
      projectId: PROJECT_A,
    });
    const r3 = await service.createWarRoom(ALICE, {
      title: "Room 3",
      projectId: PROJECT_A,
    });
    await service.createWarRoom(ADMIN_USER, {
      title: "Admin Room B",
      projectId: PROJECT_B,
    });

    const bobLimited = await service.listWarRooms(BOB, { limit: 2 });
    expect(bobLimited.total).toBe(3);
    expect(bobLimited.items).toHaveLength(2);
    expect(bobLimited.items.map((item) => item.id)).toEqual([r3.id, r2.id]);
    expect(bobLimited.items.map((item) => item.id)).not.toContain(r1.id);

    // Must never perform an unbounded warRooms.find() table scan
    expect(roomFindCalls).toHaveLength(0);
    expect(roomFindAndCountCalls).toHaveLength(1);
    const call = roomFindAndCountCalls[0]!;
    expect(call.take).toBe(2);
    expect(call.order).toEqual({
      updatedAt: "DESC",
      createdAt: "DESC",
      id: "DESC",
    });
    expect(Array.isArray(call.where)).toBe(true);
    expect(call.where).toHaveLength(3);
  });

  it("treats API key principals as non-ADMIN and fails closed on project_members lookup errors", async () => {
    const { service } = createHarness({ projectMembersThrows: true });

    // ADMIN creates a project-scoped war room
    const adminRoom = await service.createWarRoom(ADMIN_USER, {
      title: "Control plane ingress timeout",
      projectId: PROJECT_A,
    });

    // API key for Alice cannot see ADMIN's room when project_members errors (fail-closed)
    expect((await service.listWarRooms(ALICE_API_KEY)).total).toBe(0);
    await expect(
      service.getWarRoomDetail(ALICE_API_KEY, adminRoom.id),
    ).rejects.toThrow(NotFoundException);

    // API key for Alice CAN create an unscoped war room and see it
    const ownRoom = await service.createWarRoom(ALICE_API_KEY, {
      title: "CLI-triggered executor timeout triage",
      severity: "SEV3",
    });
    expect(ownRoom.createdBy).toBe(ALICE.id);
    expect((await service.listWarRooms(ALICE_API_KEY)).total).toBe(1);
  });
});

describe("IncidentWarRoomService — Lifecycle, Targeted Update & Timeline Ordering", () => {
  it("opens war room with initial alert event, uses targeted column update on PATCH, manages resolvedAt & status_change events, and preserves chronological order", async () => {
    const { service, auditLogs, roomUpdateCalls, getRoomSaveCount } =
      createHarness();

    const opened = await service.createWarRoom(ALICE, {
      title: "Executor pool memory exhaustion",
      severity: "SEV1",
      summary: "Workers OOM-killed under batch backfill.",
      linkedExecutionIds: [EXEC_1, EXEC_1], // deduplicated
      linkedSessionIds: [SESSION_1],
      linkedOrchestrationRunIds: [ORCH_RUN_1],
      linkedSopIds: [SOP_1],
      participatingEmployeeIds: [EMP_1],
      actionItems: [
        {
          title: "Cap concurrent python tasks per executor",
          kind: "config",
          status: "open",
          ownerNote: "sre-runtime",
          targetRef: "EXECUTOR_MAX_CONCURRENCY",
        },
      ],
    });

    expect(opened.status).toBe("open");
    expect(opened.resolvedAt).toBeNull();
    expect(opened.linkedExecutionIds).toEqual([EXEC_1]);
    expect(opened.actionItems).toHaveLength(1);
    expect(opened.actionItems[0].id).toBeTruthy();
    expect(opened.events).toHaveLength(1);
    expect(opened.events[0].eventKind).toBe("alert");
    expect(opened.events[0].sourceRef).toBe(EXEC_1);

    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: INCIDENT_WAR_ROOM_CREATE_AUDIT_ACTION,
      resource: INCIDENT_WAR_ROOM_AUDIT_RESOURCE,
      resourceId: opened.id,
      userId: ALICE.id,
    });

    const saveCountAfterCreate = getRoomSaveCount();

    // Append an earlier-dated triage event and a later mitigation event
    const mitigationEvent = await service.appendEvent(ALICE, opened.id, {
      eventKind: "mitigation",
      title: "Applied worker concurrency throttle",
      detail: "Reduced concurrency limit from 16 to 6.",
      sourceRef: SOP_1,
      actorEmployeeId: EMP_1,
      occurredAt: "2026-12-27T01:15:00.000Z",
    });
    const triageEvent = await service.appendEvent(ALICE, opened.id, {
      eventKind: "triage",
      title: "Identified leak in batch CSV parser",
      detail: "Heap snapshots pointed to unbounded row buffer.",
      occurredAt: "2026-12-27T01:05:00.000Z",
    });

    // PATCH to resolved -> targeted update() only, auto-stamps resolvedAt, logs status_change event
    const resolved = await service.updateWarRoom(ALICE, opened.id, {
      status: "resolved",
      statusNote: "Memory stabilized below 45% across all nodes for 30m.",
      actionItems: [
        {
          id: opened.actionItems[0].id,
          title: opened.actionItems[0].title,
          kind: "config",
          status: "done",
          ownerNote: "sre-runtime",
          targetRef: "EXECUTOR_MAX_CONCURRENCY",
        },
        {
          title: "Add RSS memory saturation alert rule",
          kind: "monitor",
          status: "open",
        },
      ],
    });

    // Confirm PATCH used targeted update() and did NOT call full-row save()
    expect(getRoomSaveCount()).toBe(saveCountAfterCreate);
    const patchCall = roomUpdateCalls.find(
      (c) => c.partial.status === "resolved",
    );
    expect(patchCall).toBeDefined();
    expect(patchCall!.partial.title).toBeUndefined();
    expect(patchCall!.partial.severity).toBeUndefined();
    expect(patchCall!.partial.resolvedAt).toBeInstanceOf(Date);

    expect(resolved.status).toBe("resolved");
    expect(resolved.resolvedAt).not.toBeNull();
    expect(resolved.actionItems).toHaveLength(2);
    expect(resolved.actionItems[0].status).toBe("done");

    // Verify status_change event was created
    const statusChangeEvents = resolved.events.filter(
      (e) => e.eventKind === "status_change",
    );
    expect(statusChangeEvents).toHaveLength(1);
    expect(statusChangeEvents[0].title).toContain("open -> resolved");
    expect(statusChangeEvents[0].detail).toContain("Memory stabilized");

    // Verify chronological event ordering: alert (04:00:01) -> triage (04:05) -> mitigation (04:15) -> status_change (now)
    const eventIds = resolved.events.map((e) => e.id);
    expect(eventIds.indexOf(triageEvent.id)).toBeLessThan(
      eventIds.indexOf(mitigationEvent.id),
    );
    expect(eventIds.indexOf(opened.events[0].id)).toBe(0);

    // Repeating PATCH with same status does NOT emit duplicate status_change or overwrite resolvedAt
    const prevResolvedAt = resolved.resolvedAt;
    const sameStatus = await service.updateWarRoom(ALICE, opened.id, {
      status: "resolved",
      summary: "Updated final summary.",
    });
    expect(sameStatus.resolvedAt).toBe(prevResolvedAt);
    expect(
      sameStatus.events.filter((e) => e.eventKind === "status_change"),
    ).toHaveLength(1);

    // Reopening from resolved -> monitoring clears resolvedAt and logs status_change
    const reopened = await service.updateWarRoom(ALICE, opened.id, {
      status: "monitoring",
      statusNote: "Observing secondary spike on EU shard.",
    });
    expect(reopened.status).toBe("monitoring");
    expect(reopened.resolvedAt).toBeNull();
    expect(
      reopened.events.filter((e) => e.eventKind === "status_change"),
    ).toHaveLength(2);

    // Audit recorded create + 3 updates
    const updateAudits = auditLogs.filter(
      (l) => l.action === INCIDENT_WAR_ROOM_UPDATE_AUDIT_ACTION,
    );
    expect(updateAudits).toHaveLength(3);
  });

  it("filters listWarRooms by status, severity, projectId, and limit", async () => {
    const { service } = createHarness();

    const r1 = await service.createWarRoom(ADMIN_USER, {
      title: "Incident 1",
      severity: "SEV1",
      projectId: PROJECT_A,
    });
    await service.createWarRoom(ADMIN_USER, {
      title: "Incident 2",
      severity: "SEV2",
      projectId: PROJECT_A,
    });
    const r3 = await service.createWarRoom(ADMIN_USER, {
      title: "Incident 3",
      severity: "SEV1",
      projectId: PROJECT_B,
    });
    await service.updateWarRoom(ADMIN_USER, r3.id, { status: "resolved" });

    const sev1Open = await service.listWarRooms(ADMIN_USER, {
      severity: "SEV1",
      status: "open",
    });
    expect(sev1Open.total).toBe(1);
    expect(sev1Open.items[0].id).toBe(r1.id);

    const limited = await service.listWarRooms(ADMIN_USER, { limit: 2 });
    expect(limited.total).toBe(3);
    expect(limited.items).toHaveLength(2);

    await expect(
      service.getWarRoomDetail(ADMIN_USER, MISSING_ROOM_ID),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.getWarRoomDetail(ADMIN_USER, "not-a-uuid"),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("IncidentWarRoomService — Deterministic Auto-Postmortem & Secret Redaction", () => {
  it("scrubs secrets before truncation on write and export, and generates deterministic Markdown + JSON with 64-char SHA-256", async () => {
    const { service, roomsStore, auditLogs } = createHarness();

    const rawJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJvcHMtMSJ9.signature1234567890abcdef";
    const rawApiKey = "sk-live-1234567890abcdefghijklmnopqrstuvwxyz";
    const rawPem =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----";

    // Secret placed right at the 200-char title truncation boundary to verify redaction BEFORE truncation
    const longPrefix = "A".repeat(175);
    const created = await service.createWarRoom(ALICE, {
      title: `${longPrefix} Bearer ${rawJwt}`,
      severity: "SEV1",
      summary: `DB_PASSWORD=SuperSecretPass99\nKey=${rawApiKey}\n${rawPem}`,
      linkedExecutionIds: [EXEC_1],
      linkedSessionIds: [SESSION_1],
      linkedOrchestrationRunIds: [ORCH_RUN_1],
      linkedSopIds: [SOP_1],
      participatingEmployeeIds: [EMP_1],
      actionItems: [
        {
          id: "act-1",
          title: `Rotate leaked token ${rawApiKey}`,
          kind: "patch",
          status: "done",
          ownerNote: "DB_PASSWORD=InlineOwnerSecret",
          targetRef: `Bearer ${rawJwt}`,
        },
        {
          id: "act-2",
          title: "Add secret scanner pre-commit hook",
          kind: "sop",
          status: "open",
        },
      ],
    });

    // Verify secrets were redacted BEFORE truncation
    expect(created.title).not.toContain("eyJhbGciOiJIUzI1Ni");
    expect(created.title.length).toBeLessThanOrEqual(200);
    expect(created.summary).not.toContain("SuperSecretPass99");
    expect(created.summary).not.toContain("sk-live-1234567890");
    expect(created.summary).not.toContain("MIIEvQIBADANBgkqhkiG");
    expect(created.summary).toContain("[REDACTED");
    expect(created.actionItems[0].title).not.toContain("sk-live-1234567890");
    expect(created.actionItems[0].ownerNote).not.toContain("InlineOwnerSecret");
    expect(created.actionItems[0].targetRef).not.toContain(
      "eyJhbGciOiJIUzI1Ni",
    );

    // Append event containing pipe characters, newlines, and secrets
    await service.appendEvent(ALICE, created.id, {
      eventKind: "decision",
      title: "Mitigation | Cut over traffic",
      detail: `Line 1 | token=${rawApiKey}\nLine 2 | Bearer ${rawJwt}`,
      sourceRef: `auth=Bearer ${rawJwt}`,
      occurredAt: "2026-12-27T01:20:00.000Z",
    });

    // Simulate defense-in-depth: even if a legacy DB row still had a secret, export scrubs it
    const stored = roomsStore.get(created.id)!;
    stored.summary = `${stored.summary}\nLEGACY_TOKEN=UltraSecretLegacyToken99`;

    // Export twice at different wall-clock timestamps while still open -> MUST be byte-identical!
    const openExport1 = await service.generatePostmortem(ALICE, created.id, {
      generatedAt: new Date("2026-12-27T05:00:00.000Z"),
    });
    const openExport2 = await service.generatePostmortem(ALICE, created.id, {
      generatedAt: new Date("2026-12-27T06:30:00.000Z"),
    });

    expect(openExport1.schemaVersion).toBe(INCIDENT_POSTMORTEM_SCHEMA_VERSION);
    expect(openExport1.scrubbed).toBe(true);
    expect(openExport1.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(openExport1.markdown).toBe(openExport2.markdown);
    expect(openExport1.contentSha256).toBe(openExport2.contentSha256);
    expect(openExport1.postmortem).toEqual(openExport2.postmortem);
    expect(openExport1.generatedAt).not.toBe(openExport2.generatedAt);
    expect(openExport1.postmortem.durationBasis).toBe("last_activity");

    // SHA-256 matches exact UTF-8 digest of markdown
    const expectedHash = createHash("sha256")
      .update(openExport1.markdown, "utf8")
      .digest("hex");
    expect(openExport1.contentSha256).toBe(expectedHash);

    // Zero raw secrets in Markdown or structured JSON
    const serialized = `${openExport1.markdown}\n${JSON.stringify(openExport1.postmortem)}`;
    expect(serialized).not.toContain("SuperSecretPass99");
    expect(serialized).not.toContain("UltraSecretLegacyToken99");
    expect(serialized).not.toContain("sk-live-1234567890");
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1Ni");
    expect(serialized).not.toContain("MIIEvQIBADANBgkqhkiG");

    // Verify synthesized sections: header, linked resources, escaped timeline table, action checklist
    expect(openExport1.markdown).toContain("# Incident Postmortem:");
    expect(openExport1.markdown).toContain(`\`${EXEC_1}\``);
    expect(openExport1.markdown).toContain(`\`${SESSION_1}\``);
    expect(openExport1.markdown).toContain(`\`${ORCH_RUN_1}\``);
    expect(openExport1.markdown).toContain(`\`${SOP_1}\``);
    expect(openExport1.markdown).toContain(`\`${EMP_1}\``);
    expect(openExport1.markdown).toContain("Mitigation \\| Cut over traffic");
    expect(openExport1.markdown).toContain("<br/>");
    expect(openExport1.markdown).toContain("- [x] **[PATCH]**");
    expect(openExport1.markdown).toContain("- [ ] **[SOP]**");
    expect(openExport1.postmortem.actionItemSummary).toEqual({
      total: 2,
      open: 1,
      done: 1,
    });

    // Resolve the war room -> duration basis switches to `resolved` and hash updates deterministically
    await service.updateWarRoom(ALICE, created.id, { status: "resolved" });
    const resolvedExport1 = await service.generatePostmortem(
      ALICE,
      created.id,
      { generatedAt: new Date("2026-12-27T07:00:00.000Z") },
    );
    const resolvedExport2 = await service.generatePostmortem(
      ALICE,
      created.id,
      { generatedAt: new Date("2026-12-27T08:00:00.000Z") },
    );
    expect(resolvedExport1.postmortem.durationBasis).toBe("resolved");
    expect(resolvedExport1.postmortem.resolvedAt).not.toBeNull();
    expect(resolvedExport1.contentSha256).toBe(resolvedExport2.contentSha256);
    expect(resolvedExport1.contentSha256).not.toBe(openExport1.contentSha256);

    // Audit emitted `incident_war_room.postmortem_export`
    const exportAudits = auditLogs.filter(
      (l) => l.action === INCIDENT_WAR_ROOM_POSTMORTEM_EXPORT_AUDIT_ACTION,
    );
    expect(exportAudits).toHaveLength(4);
    expect(exportAudits[0].detail).toMatchObject({
      warRoomId: created.id,
      contentSha256: openExport1.contentSha256,
      scrubbed: true,
    });
  });

  it("stays fail-open when AuditService.log throws on create, update, and postmortem export", async () => {
    const { service } = createHarness({ auditThrows: true });

    const created = await service.createWarRoom(ALICE, {
      title: "Audit outage resilience test",
      severity: "SEV3",
    });
    const updated = await service.updateWarRoom(ALICE, created.id, {
      status: "resolved",
    });
    const postmortem = await service.generatePostmortem(ALICE, created.id);

    expect(updated.status).toBe("resolved");
    expect(postmortem.contentSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("IncidentWarRoomController — Route Ordering, AuthZ Metadata & Query DTOs", () => {
  it("declares JwtAuthGuard, @Roles(ADMIN, USER) on class & every route, zero @WriteGuard, static routes strictly before :id, and HTTP 200 on postmortem", () => {
    const basePath = Reflect.getMetadata(
      PATH_METADATA,
      IncidentWarRoomController,
    );
    expect(basePath).toBe("incident-war-room");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      IncidentWarRoomController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      IncidentWarRoomController,
    ) as UserRole[];
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, IncidentWarRoomController),
    ).toBeUndefined();

    const proto = IncidentWarRoomController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof IncidentWarRoomController] === "function",
    );

    const routes: Array<{
      name: string;
      path: string;
      roles: UserRole[];
      httpCode?: number;
    }> = [];

    for (const name of methodNames) {
      const handler = proto[name as keyof IncidentWarRoomController] as object;
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      const routeMethod = Reflect.getMetadata(METHOD_METADATA, handler);
      if (routePath === undefined || routeMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, handler) as
        number | undefined;

      expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(writeGuard).toBeUndefined();
      routes.push({ name, path: routePath, roles: roles!, httpCode });
    }

    expect(routes).toHaveLength(6);

    // Every static route ("/" / "") must precede any ":id" route
    const firstParamIdx = routes.findIndex((r) => r.path.includes(":id"));
    expect(firstParamIdx).toBe(2);
    const staticAfterParam = routes
      .slice(firstParamIdx)
      .filter((r) => !r.path.includes(":id"));
    expect(staticAfterParam).toEqual([]);

    // POST :id/postmortem explicitly returns HTTP 200
    const postmortemRoute = routes.find((r) => r.path === ":id/postmortem");
    expect(postmortemRoute).toBeDefined();
    expect(postmortemRoute!.httpCode).toBe(HttpStatus.OK);
  });

  it("tolerates empty query string params cleanly via ListIncidentWarRoomsQueryDto transforms", async () => {
    const dto = plainToInstance(ListIncidentWarRoomsQueryDto, {
      status: "",
      severity: "  ",
      projectId: "",
      limit: "25",
    });
    expect(await validate(dto)).toEqual([]);
    expect(dto.status).toBeUndefined();
    expect(dto.severity).toBeUndefined();
    expect(dto.projectId).toBeUndefined();
    expect(dto.limit).toBe(25);
  });

  it("accepts DEFAULT_PROJECT_ID (non-RFC-4122 version-0 UUID) through ValidationPipe and rejects non-UUID strings with 400", async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    const validQuery = (await pipe.transform(
      { projectId: DEFAULT_PROJECT_ID },
      { type: "query", metatype: ListIncidentWarRoomsQueryDto },
    )) as ListIncidentWarRoomsQueryDto;
    expect(validQuery.projectId).toBe(DEFAULT_PROJECT_ID);

    const validCreate = (await pipe.transform(
      { title: "Default project incident", projectId: DEFAULT_PROJECT_ID },
      { type: "body", metatype: CreateIncidentWarRoomDto },
    )) as CreateIncidentWarRoomDto;
    expect(validCreate.projectId).toBe(DEFAULT_PROJECT_ID);

    const validEvent = (await pipe.transform(
      {
        eventKind: "triage",
        title: "Investigating default project",
        actorEmployeeId: DEFAULT_PROJECT_ID,
      },
      { type: "body", metatype: CreateIncidentWarRoomEventDto },
    )) as CreateIncidentWarRoomEventDto;
    expect(validEvent.actorEmployeeId).toBe(DEFAULT_PROJECT_ID);

    await expect(
      pipe.transform(
        { projectId: "not-a-uuid" },
        { type: "query", metatype: ListIncidentWarRoomsQueryDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { title: "Invalid project", projectId: "not-a-uuid" },
        { type: "body", metatype: CreateIncidentWarRoomDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        {
          eventKind: "triage",
          title: "Invalid employee UUID",
          actorEmployeeId: "not-a-uuid",
        },
        { type: "body", metatype: CreateIncidentWarRoomEventDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
