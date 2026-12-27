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
import { AddEmployeeRoundtables1790000000444 } from "../../../migrations/1790000000444-AddEmployeeRoundtables";
import type { AiService } from "../../ai/ai.service";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { Employee } from "../../employee/entities/employee.entity";
import type {
  ProjectMember,
  ProjectRole,
} from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateRoundtableRoomDto,
  ListRoundtableRoomsQueryDto,
  PostRoundtableMessageDto,
  ROUNDTABLE_MINUTES_SCHEMA_VERSION,
} from "../dto/roundtable.dto";
import { RoundtableParticipant } from "../entities/roundtable-participant.entity";
import { RoundtableRoom } from "../entities/roundtable-room.entity";
import { RoundtableTurn } from "../entities/roundtable-turn.entity";
import { RoundtableController } from "../roundtable.controller";
import {
  ROUNDTABLE_ARCHIVE_AUDIT_ACTION,
  ROUNDTABLE_AUDIT_RESOURCE,
  ROUNDTABLE_CONCLUDE_AUDIT_ACTION,
  ROUNDTABLE_CREATE_AUDIT_ACTION,
  RoundtableService,
} from "../roundtable.service";
import {
  extractMentionedParticipants,
  selectDispatchTargets,
  synthesizeRoundtableMinutes,
} from "../roundtable.util";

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
  keyPrefix: "acf_rt_test",
  apiKeyId: 202,
  scope: "trigger",
};

const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EMP_SRE = "11111111-1111-4111-8111-111111111111";
const EMP_SEC = "22222222-2222-4222-8222-222222222222";
const EMP_DBA = "33333333-3333-4333-8333-333333333333";
const EMP_QA = "44444444-4444-4444-8444-444444444444";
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

function makeInMemoryRepo<T extends { id?: string }>(
  initial: T[] = [],
  opts: { onInsert?: (row: T) => void } = {},
) {
  const rows: T[] = initial.map((r) => ({ ...r }));

  const repo = {
    rows,
    create: jest.fn((partial: Partial<T>) => ({
      ...(partial as T),
    })),
    insert: jest.fn(async (entity: Partial<T>) => {
      const now = new Date();
      const row = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: (entity as Record<string, unknown>).createdAt ?? now,
        updatedAt: (entity as Record<string, unknown>).updatedAt ?? now,
      } as unknown as T;
      opts.onInsert?.(row);
      rows.push(row);
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(
      async (criteria: FindOptionsWhere<T>, partial: Partial<T>) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhereClause(rows[i], criteria)) {
            rows[i] = { ...rows[i], ...partial };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    find: jest.fn(async (options?: FindManyOptions<T>) => {
      return rows
        .filter((row) => matchesWhere(row, options?.where))
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (options: FindOneOptions<T>) => {
      const hit = rows.find((row) => matchesWhere(row, options?.where));
      return hit ? { ...hit } : null;
    }),
  };

  return repo;
}

interface HarnessOptions {
  memberships?: Array<{ projectId: string; userId: number; role: ProjectRole }>;
  employees?: Array<{ id: string; name: string }>;
  auditThrows?: boolean;
  membershipThrows?: boolean;
  aiChatImpl?: jest.Mock;
  onTurnInsert?: (row: RoundtableTurn) => void;
}

function createHarness(opts: HarnessOptions = {}) {
  const roomRepo = makeInMemoryRepo<RoundtableRoom>();
  const participantRepo = makeInMemoryRepo<RoundtableParticipant>();
  const turnRepo = makeInMemoryRepo<RoundtableTurn>([], {
    onInsert: opts.onTurnInsert,
  });

  const membershipRows: ProjectMember[] = (opts.memberships ?? []).map((m) => ({
    id: randomUUID(),
    projectId: m.projectId,
    userId: m.userId,
    role: m.role,
    createdAt: new Date(),
  }));
  const projectMemberRepo = makeInMemoryRepo<ProjectMember & { id?: string }>(
    membershipRows,
  );
  if (opts.membershipThrows) {
    projectMemberRepo.find.mockRejectedValue(new Error("db connection lost"));
    projectMemberRepo.findOne.mockRejectedValue(
      new Error("db connection lost"),
    );
  }

  const employeeRepo = makeInMemoryRepo<Employee>(
    (opts.employees ?? []).map(
      (e) =>
        ({
          id: e.id,
          name: e.name,
        }) as Employee,
    ),
  );

  const auditLogs: AuditLogPayload[] = [];
  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (opts.auditThrows) {
        throw new Error(
          "audit sink unavailable Bearer sk-secret-audit-token-1234567890",
        );
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const aiService = opts.aiChatImpl
    ? ({
        chatMultimodal: opts.aiChatImpl,
      } as unknown as AiService)
    : null;

  const service = new RoundtableService(
    roomRepo as unknown as Repository<RoundtableRoom>,
    participantRepo as unknown as Repository<RoundtableParticipant>,
    turnRepo as unknown as Repository<RoundtableTurn>,
    projectMemberRepo as unknown as Repository<ProjectMember>,
    employeeRepo as unknown as Repository<Employee>,
    auditService,
    aiService,
  );

  return {
    service,
    roomRepo,
    participantRepo,
    turnRepo,
    projectMemberRepo,
    employeeRepo,
    auditLogs,
    auditService,
    aiService,
  };
}

describe("Migration 444 & Entity Schema Invariants", () => {
  it("declares symmetric idempotent up()/down() with integer user FKs and no CONCURRENTLY", async () => {
    const migration = new AddEmployeeRoundtables1790000000444();
    expect(migration.name).toBe("AddEmployeeRoundtables1790000000444");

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

    const upJoined = upSqls.join("\n");
    const downJoined = downSqls.join("\n");

    expect(upJoined).toContain('CREATE TABLE IF NOT EXISTS "roundtable_rooms"');
    expect(upJoined).toContain(
      'CREATE TABLE IF NOT EXISTS "roundtable_participants"',
    );
    expect(upJoined).toContain('CREATE TABLE IF NOT EXISTS "roundtable_turns"');
    expect(upJoined).toContain('"created_by" integer NULL');
    expect(upJoined).toContain('"speaker_user_id" integer NULL');
    expect(upJoined).toContain(
      'REFERENCES "roundtable_rooms" ("id") ON DELETE CASCADE',
    );
    expect(upJoined).not.toMatch(/CONCURRENTLY/i);

    const createdIndexes = [
      ...upJoined.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/g,
      ),
    ].map((m) => m[1]);
    const droppedIndexes = [
      ...downJoined.matchAll(/DROP\s+INDEX\s+IF\s+EXISTS\s+"([^"]+)"/g),
    ].map((m) => m[1]);

    expect(createdIndexes.length).toBe(7);
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());
    expect(downJoined).toContain('DROP TABLE IF EXISTS "roundtable_turns"');
    expect(downJoined).toContain(
      'DROP TABLE IF EXISTS "roundtable_participants"',
    );
    expect(downJoined).toContain('DROP TABLE IF EXISTS "roundtable_rooms"');
  });

  it("declares zero @Index or @Unique decorators on Roundtable entities (check-index-drift)", () => {
    const storage = getMetadataArgsStorage();
    const targets = new Set<unknown>([
      RoundtableRoom,
      RoundtableParticipant,
      RoundtableTurn,
    ]);
    const indexes = storage.indices.filter((i) => targets.has(i.target));
    const uniques = storage.uniques.filter((u) => targets.has(u.target));
    expect(indexes).toEqual([]);
    expect(uniques).toEqual([]);
  });
});

describe("RoundtableController Authz & Route Order Metadata", () => {
  it("uses JwtAuthGuard + @Roles(ADMIN, USER), zero @WriteGuard, static routes before :id, HTTP 200 on POST actions", () => {
    expect(Reflect.getMetadata(PATH_METADATA, RoundtableController)).toBe(
      "roundtables",
    );
    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      RoundtableController,
    );
    expect(classGuards).toEqual([JwtAuthGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, RoundtableController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, RoundtableController),
    ).toBeUndefined();

    const proto = RoundtableController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );
    const routes = methodNames.map((name) => {
      const fn = (proto as unknown as Record<string, object>)[name];
      return {
        name,
        path: String(Reflect.getMetadata(PATH_METADATA, fn) ?? ""),
        method: Reflect.getMetadata(METHOD_METADATA, fn),
        roles: Reflect.getMetadata(ROLES_KEY, fn),
        writeGuard: Reflect.getMetadata(WRITE_GUARD_KEY, fn),
        httpCode: Reflect.getMetadata(HTTP_CODE_METADATA, fn),
      };
    });

    // Zero @WriteGuard on any route; @Roles present on every route
    for (const route of routes) {
      expect(route.writeGuard).toBeUndefined();
      expect(route.roles).toEqual([UserRole.ADMIN, UserRole.USER]);
    }

    // All static routes strictly precede parameterized :id routes
    const firstParamIdx = routes.findIndex((r) => r.path.includes(":"));
    expect(firstParamIdx).toBeGreaterThan(0);
    for (let i = firstParamIdx; i < routes.length; i += 1) {
      expect(routes[i].path).toContain(":id");
    }

    // POST :id/messages, :id/conclude, :id/archive return HTTP 200
    const byName = new Map(routes.map((r) => [r.name, r]));
    expect(byName.get("postMessage")?.httpCode).toBe(HttpStatus.OK);
    expect(byName.get("concludeRoom")?.httpCode).toBe(HttpStatus.OK);
    expect(byName.get("archiveRoom")?.httpCode).toBe(HttpStatus.OK);
  });
});

describe("roundtable.util pure routing & Decision Minutes synthesis", () => {
  const panel = [
    {
      employeeId: EMP_SRE,
      displayName: "SRE Lead",
      roleLabel: "SRE",
      sortOrder: 0,
    },
    {
      employeeId: EMP_SEC,
      displayName: "安全评审专家",
      roleLabel: "Security",
      sortOrder: 1,
    },
    {
      employeeId: EMP_DBA,
      displayName: "DBA Sentinel",
      roleLabel: "DBA",
      sortOrder: 2,
    },
  ];

  it("extracts @mentions by displayName, quoted name, roleLabel, UUID, CJK and ignores emails", () => {
    const content = `Contact ops@example.com first, then ask @"SRE Lead", @安全评审专家, and @${EMP_DBA} for sign-off.`;
    const extracted = extractMentionedParticipants(content, panel);
    expect(extracted).toEqual([EMP_SRE, EMP_SEC, EMP_DBA]);

    const roleOnly = extractMentionedParticipants(
      "Need @Security review before DB cutover",
      panel,
    );
    expect(roleOnly).toEqual([EMP_SEC]);
  });

  it("routes mention, round_robin, and bounded debate modes while enforcing currentRound < maxRounds", () => {
    // mention mode with explicit target -> ONLY mentioned target
    expect(
      selectDispatchTargets("mention", panel, [EMP_SEC], 0, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_SEC]);

    // mention mode without mention -> single rotated lead fallback
    expect(
      selectDispatchTargets("mention", panel, [], 0, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_SRE]);

    // round_robin mode -> strict deterministic 1-by-1 rotation
    expect(
      selectDispatchTargets("round_robin", panel, [EMP_DBA], 0, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_SRE]);
    expect(
      selectDispatchTargets("round_robin", panel, [], 1, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_SEC]);
    expect(
      selectDispatchTargets("round_robin", panel, [], 2, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_DBA]);
    expect(
      selectDispatchTargets("round_robin", panel, [], 3, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_SRE]);

    // debate mode -> rotated full panel; mentioned prioritized first
    expect(
      selectDispatchTargets("debate", panel, [], 1, 6).map((p) => p.employeeId),
    ).toEqual([EMP_SEC, EMP_DBA, EMP_SRE]);
    expect(
      selectDispatchTargets("debate", panel, [EMP_DBA], 0, 6).map(
        (p) => p.employeeId,
      ),
    ).toEqual([EMP_DBA, EMP_SRE, EMP_SEC]);

    // bounded maxRounds enforcement -> empty when currentRound >= maxRounds
    expect(selectDispatchTargets("debate", panel, [], 6, 6)).toEqual([]);
    expect(selectDispatchTargets("mention", panel, [EMP_SRE], 7, 6)).toEqual(
      [],
    );
  });

  it("synthesizes deterministic scrubbed Decision Minutes with valid SHA-256 checksum", () => {
    const secretToken = "sk-live-supersecretapikey1234567890abcdef";
    const room = {
      id: "55555555-5555-4555-8555-555555555555",
      title: `Release Gate Review ${secretToken}`,
      topic: "Production cutover for payment gateway v4",
      moderatorMode: "debate" as const,
      currentRound: 2,
      maxRounds: 6,
    };
    const participants = [
      {
        employeeId: EMP_SRE,
        displayName: "SRE Lead",
        roleLabel: "SRE",
        dispatchStatus: "replied" as const,
        lastLatencyMs: 120,
        turnCount: 1,
        sortOrder: 0,
      },
      {
        employeeId: EMP_SEC,
        displayName: "Security Reviewer",
        roleLabel: "Security",
        dispatchStatus: "replied" as const,
        lastLatencyMs: 240,
        turnCount: 1,
        sortOrder: 1,
      },
    ];
    const turns = [
      {
        id: "t-1",
        roundNo: 1,
        speakerType: "employee" as const,
        employeeId: EMP_SRE,
        speakerLabel: "SRE Lead",
        content:
          "Action: stage 10% canary with automated rollback on 5xx spike.",
        stance: "proposal" as const,
        createdAt: new Date("2026-12-27T01:00:00Z"),
      },
      {
        id: "t-2",
        roundNo: 1,
        speakerType: "employee" as const,
        employeeId: EMP_SEC,
        speakerLabel: "Security Reviewer",
        content: `Risk: found leaked credential ${secretToken}; rotate keys before rollout.`,
        stance: "concern" as const,
        createdAt: new Date("2026-12-27T01:00:05Z"),
      },
      {
        id: "t-3",
        roundNo: 2,
        speakerType: "employee" as const,
        employeeId: EMP_SRE,
        speakerLabel: "SRE Lead",
        content: "Confirmed key rotation complete; ready to proceed.",
        stance: "support" as const,
        createdAt: new Date("2026-12-27T01:01:00Z"),
      },
    ];

    const fixedDate = "2026-12-27T02:00:00.000Z";
    const minutes1 = synthesizeRoundtableMinutes(room, participants, turns, {
      generatedAt: fixedDate,
    });
    const minutes2 = synthesizeRoundtableMinutes(room, participants, turns, {
      generatedAt: fixedDate,
    });

    expect(minutes1).toEqual(minutes2);
    expect(minutes1.schemaVersion).toBe(ROUNDTABLE_MINUTES_SCHEMA_VERSION);
    expect(minutes1.scrubbed).toBe(true);
    expect(minutes1.consensus.length).toBeGreaterThanOrEqual(1);
    expect(minutes1.dissents.length).toBe(1);
    expect(minutes1.risks.length).toBeGreaterThanOrEqual(1);
    expect(minutes1.actionItems.length).toBeGreaterThanOrEqual(1);
    expect(minutes1.participantStats).toHaveLength(2);
    expect(minutes1.participantStats[0].stances).toEqual({
      support: 1,
      concern: 0,
      proposal: 1,
      neutral: 0,
    });

    // Secret never leaks into any field or markdown
    const serialized = JSON.stringify(minutes1);
    expect(serialized).not.toContain(secretToken);
    expect(minutes1.markdown).toContain("[REDACTED]");

    // SHA-256 matches raw UTF-8 markdown
    const expectedHash = createHash("sha256")
      .update(minutes1.markdown, "utf8")
      .digest("hex");
    expect(minutes1.contentSha256).toBe(expectedHash);
    expect(minutes1.contentSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("RoundtableService end-to-end behavior", () => {
  it("creates a room with 2..6 participants, enriches omitted displayName from Employee, scrubs secrets, and logs audit", async () => {
    const h = createHarness({
      memberships: [{ projectId: PROJECT_A, userId: ALICE.id, role: "editor" }],
      employees: [
        { id: EMP_SRE, name: "Sentinel SRE" },
        { id: EMP_SEC, name: "Aegis Security" },
      ],
    });

    const leaked =
      "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789";
    const created = await h.service.createRoom(ALICE, {
      title: `SEV1 Failover Cutover ${leaked}`,
      topic: `Decide failover order for cluster-eu ${leaked}`,
      projectId: PROJECT_A,
      moderatorMode: "debate",
      maxRounds: 4,
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE Lead" },
        { employeeId: EMP_SEC, roleLabel: "Security Auditor" },
      ],
    });

    expect(created.status).toBe("active");
    expect(created.currentRound).toBe(0);
    expect(created.maxRounds).toBe(4);
    expect(created.createdBy).toBe(ALICE.id);
    expect(created.participants).toHaveLength(2);
    expect(created.participants[0].displayName).toBe("Sentinel SRE");
    expect(created.participants[1].displayName).toBe("Aegis Security");
    expect(created.participants.every((p) => p.dispatchStatus === "idle")).toBe(
      true,
    );
    expect(created.turns).toHaveLength(1);
    expect(created.turns[0].speakerType).toBe("moderator");
    expect(created.turns[0].roundNo).toBe(0);
    expect(created.minutes).toBeNull();

    // Secret scrubbing enforced on title, topic, and opening turn
    expect(created.title).not.toContain("eyJhbGci");
    expect(created.topic).not.toContain("eyJhbGci");
    expect(created.turns[0].content).not.toContain("eyJhbGci");

    // Audit emitted
    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]).toMatchObject({
      action: ROUNDTABLE_CREATE_AUDIT_ACTION,
      resource: ROUNDTABLE_AUDIT_RESOURCE,
      resourceId: created.id,
      userId: ALICE.id,
    });
  });

  it("rejects <2 or >6 participants, duplicate employeeIds, and non-member project creation", async () => {
    const h = createHarness({
      memberships: [{ projectId: PROJECT_A, userId: ALICE.id, role: "editor" }],
    });

    await expect(
      h.service.createRoom(ALICE, {
        title: "Too Small",
        topic: "Only one seat",
        participants: [{ employeeId: EMP_SRE, roleLabel: "SRE" }],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.createRoom(ALICE, {
        title: "Duplicate Seat",
        topic: "Same employee twice",
        participants: [
          { employeeId: EMP_SRE, roleLabel: "SRE 1" },
          { employeeId: EMP_SRE, roleLabel: "SRE 2" },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.createRoom(BOB, {
        title: "Unauthorized Project Scope",
        topic: "Bob is not in Project A",
        projectId: PROJECT_A,
        participants: [
          { employeeId: EMP_SRE, roleLabel: "SRE" },
          { employeeId: EMP_SEC, roleLabel: "Security" },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it("enforces strict visibility (ADMIN, creator, project_members; 404 oracle defense & fail-closed)", async () => {
    const h = createHarness({
      memberships: [
        { projectId: PROJECT_A, userId: ALICE.id, role: "editor" },
        { projectId: PROJECT_A, userId: BOB.id, role: "viewer" },
      ],
    });

    const projectRoom = await h.service.createRoom(ALICE, {
      title: "Project A Release Review",
      topic: "Check canary metrics",
      projectId: PROJECT_A,
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_SEC, roleLabel: "Security", displayName: "Sec" },
      ],
    });

    const privateRoom = await h.service.createRoom(ALICE, {
      title: "Alice Private Architecture Review",
      topic: "No project scope",
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_DBA, roleLabel: "DBA", displayName: "DBA" },
      ],
    });

    // ADMIN sees both
    expect((await h.service.listRooms(ADMIN_USER)).total).toBe(2);
    // Creator Alice (and her API key) sees both
    expect((await h.service.listRooms(ALICE)).total).toBe(2);
    expect((await h.service.listRooms(ALICE_API_KEY)).total).toBe(2);
    // Project A member Bob sees only Project A room
    const bobList = await h.service.listRooms(BOB);
    expect(bobList.items.map((r) => r.id)).toEqual([projectRoom.id]);
    // Unrelated Charlie sees zero and gets 404 on detail/messages/conclude
    expect((await h.service.listRooms(CHARLIE)).total).toBe(0);
    await expect(
      h.service.getRoomDetail(CHARLIE, projectRoom.id),
    ).rejects.toThrow(NotFoundException);
    await expect(h.service.getRoomDetail(BOB, privateRoom.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      h.service.getRoomDetail(ADMIN_USER, MISSING_ROOM_ID),
    ).rejects.toThrow(NotFoundException);

    // Fail-closed when membership lookup errors
    const failing = createHarness({ membershipThrows: true });
    const adminProjRoom = await failing.service.createRoom(ADMIN_USER, {
      title: "Fail Closed Room",
      topic: "Project B incident",
      projectId: PROJECT_B,
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_SEC, roleLabel: "Security", displayName: "Sec" },
      ],
    });
    expect((await failing.service.listRooms(BOB)).total).toBe(0);
    await expect(
      failing.service.getRoomDetail(BOB, adminProjRoom.id),
    ).rejects.toThrow(NotFoundException);
  });

  it("dispatches messages across mention/round_robin/debate, updates status/latency, and enforces maxRounds (409)", async () => {
    const h = createHarness();
    const room = await h.service.createRoom(ALICE, {
      title: "DB Migration Cutover",
      topic: "Zero-downtime index rollout",
      moderatorMode: "mention",
      maxRounds: 2,
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE-Bot" },
        { employeeId: EMP_SEC, roleLabel: "Security", displayName: "Sec-Bot" },
        { employeeId: EMP_DBA, roleLabel: "DBA", displayName: "DBA-Bot" },
      ],
    });

    // Round 1: @DBA-Bot only
    const r1 = await h.service.postMessage(ALICE, room.id, {
      content:
        "Hey @DBA-Bot, verify lock risk with api_key=sk-test1234567890abcdef1234",
      stance: "proposal",
    });
    expect(r1.roundNo).toBe(1);
    expect(r1.maxRoundsReached).toBe(false);
    expect(r1.humanTurn.mentionedEmployeeIds).toEqual([EMP_DBA]);
    expect(r1.humanTurn.content).not.toContain("sk-test1234567890");
    expect(r1.dispatchedTurns).toHaveLength(1);
    expect(r1.dispatchedTurns[0].employeeId).toBe(EMP_DBA);

    const dbaAfterR1 = r1.participants.find((p) => p.employeeId === EMP_DBA)!;
    const sreAfterR1 = r1.participants.find((p) => p.employeeId === EMP_SRE)!;
    expect(dbaAfterR1.dispatchStatus).toBe("replied");
    expect(dbaAfterR1.turnCount).toBe(1);
    expect(typeof dbaAfterR1.lastLatencyMs).toBe("number");
    expect(sreAfterR1.dispatchStatus).toBe("idle");

    // Round 2: explicit mentionedEmployeeIds -> hits maxRounds (2/2)
    const r2 = await h.service.postMessage(ALICE, room.id, {
      content: "Please check rollback thresholds and security scope.",
      mentionedEmployeeIds: [EMP_SRE, EMP_SEC],
    });
    expect(r2.roundNo).toBe(2);
    expect(r2.maxRoundsReached).toBe(true);
    expect(r2.dispatchedTurns.map((t) => t.employeeId)).toEqual([
      EMP_SRE,
      EMP_SEC,
    ]);

    // Round 3: rejected with 409 Conflict because currentRound === maxRounds
    await expect(
      h.service.postMessage(ALICE, room.id, {
        content: "One more round after cap",
      }),
    ).rejects.toThrow(ConflictException);
  });

  it("enforces strict shared-transcript isolation when AiService is injected & falls back cleanly on AI errors", async () => {
    const capturedCalls: Array<Record<string, unknown>> = [];
    const aiChatImpl = jest.fn(async (req: Record<string, unknown>) => {
      capturedCalls.push(req);
      if (capturedCalls.length === 1) {
        return {
          content: JSON.stringify({
            stance: "concern",
            content:
              "Risk: canary latency budget exceeded; token sk-ai-leak-0123456789abcdef0123 must be scrubbed.",
          }),
        };
      }
      throw new Error("provider 503 overloaded");
    });

    const h = createHarness({ aiChatImpl });
    const roomA = await h.service.createRoom(ALICE, {
      title: "Room A Private Context",
      topic: "CONFIDENTIAL_ROOM_A_MARKER",
      moderatorMode: "mention",
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_SEC, roleLabel: "Security", displayName: "Sec" },
      ],
    });
    const roomB = await h.service.createRoom(ALICE, {
      title: "Room B Debate",
      topic: "Public API rate limit update",
      moderatorMode: "debate",
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_SEC, roleLabel: "Security", displayName: "Sec" },
      ],
    });

    // Post secret marker inside Room A
    await h.service.postMessage(ALICE, roomA.id, {
      content: "Discuss ROOM_A_ONLY_SECRET_NOTE @SRE",
    });
    capturedCalls.length = 0;

    // Now post inside Room B (debate -> both SRE and Sec speak)
    const resB = await h.service.postMessage(ALICE, roomB.id, {
      content: "Evaluate raising API rate limit from 100 to 500 rps.",
    });

    expect(resB.dispatchedTurns).toHaveLength(2);
    // 1st speaker used AI JSON payload (scrubbed!)
    expect(resB.dispatchedTurns[0].stance).toBe("concern");
    expect(resB.dispatchedTurns[0].content).not.toContain("sk-ai-leak");
    expect(resB.dispatchedTurns[0].content).toContain("[REDACTED]");
    // 2nd speaker fell back gracefully to deterministic synthesis when AI threw
    expect(resB.dispatchedTurns[1].content.length).toBeGreaterThan(20);

    // STRICT ISOLATION: Room B AI prompt NEVER saw Room A content or private memories
    expect(capturedCalls.length).toBe(2);
    for (const call of capturedCalls) {
      const promptBlob = JSON.stringify(call);
      expect(promptBlob).not.toContain("CONFIDENTIAL_ROOM_A_MARKER");
      expect(promptBlob).not.toContain("ROOM_A_ONLY_SECRET_NOTE");
      expect(promptBlob).toContain("sharedTranscript");
    }
  });

  it("marks participant dispatchStatus as failed if persisting a specialist turn fails", async () => {
    let empInsertCount = 0;
    const h = createHarness({
      onTurnInsert: (row) => {
        if (row.speakerType === "employee") {
          empInsertCount += 1;
          if (empInsertCount === 1) {
            throw new Error("simulated turn write failure");
          }
        }
      },
    });

    const room = await h.service.createRoom(ALICE, {
      title: "Partial Failure Room",
      topic: "Test participant failure telemetry",
      moderatorMode: "debate",
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_SEC, roleLabel: "Security", displayName: "Sec" },
      ],
    });

    const res = await h.service.postMessage(ALICE, room.id, {
      content: "Evaluate release readiness",
    });
    expect(res.dispatchedTurns).toHaveLength(1);
    const sre = res.participants.find((p) => p.employeeId === EMP_SRE)!;
    const sec = res.participants.find((p) => p.employeeId === EMP_SEC)!;
    expect(sre.dispatchStatus).toBe("failed");
    expect(sec.dispatchStatus).toBe("replied");
  });

  it("concludes room (creator/ADMIN only), persists minutes & sha256, blocks post-conclude messages, and supports archive", async () => {
    const h = createHarness({
      memberships: [
        { projectId: PROJECT_A, userId: ALICE.id, role: "editor" },
        { projectId: PROJECT_A, userId: BOB.id, role: "editor" },
      ],
    });

    const room = await h.service.createRoom(ALICE, {
      title: "Q4 Production Upgrade Go/No-Go",
      topic: "Postgres minor upgrade with read-replica failover",
      projectId: PROJECT_A,
      moderatorMode: "round_robin",
      maxRounds: 6,
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_DBA, roleLabel: "DBA", displayName: "DBA" },
      ],
    });

    // Active preview minutes
    const preview = await h.service.getMinutes(BOB, room.id);
    expect(preview.persisted).toBe(false);
    expect(preview.minutes.scrubbed).toBe(true);

    // Bob (project member) CAN post messages, but CANNOT conclude (403)
    await h.service.postMessage(BOB, room.id, {
      content: "Verify replication lag before failover.",
    });
    await expect(h.service.concludeRoom(BOB, room.id, {})).rejects.toThrow(
      ForbiddenException,
    );

    // Creator Alice concludes
    const concluded = await h.service.concludeRoom(ALICE, room.id, {
      closingNote: "Approved for Sunday 02:00 UTC maintenance window.",
    });
    expect(concluded.room.status).toBe("concluded");
    expect(concluded.room.concludedAt).not.toBeNull();
    expect(concluded.minutesSha256).toBe(concluded.minutes.contentSha256);
    expect(concluded.room.minutesSha256).toBe(concluded.minutesSha256);
    expect(concluded.minutes.scrubbed).toBe(true);

    // getMinutes now serves persisted record
    const persisted = await h.service.getMinutes(BOB, room.id);
    expect(persisted.persisted).toBe(true);
    expect(persisted.minutesSha256).toBe(concluded.minutesSha256);

    // Concluded room rejects new messages & re-conclude (409)
    await expect(
      h.service.postMessage(ALICE, room.id, { content: "Late comment" }),
    ).rejects.toThrow(ConflictException);
    await expect(h.service.concludeRoom(ALICE, room.id, {})).rejects.toThrow(
      ConflictException,
    );

    // ADMIN can archive concluded room; duplicate archive returns 409
    const archived = await h.service.archiveRoom(ADMIN_USER, room.id);
    expect(archived.status).toBe("archived");
    await expect(h.service.archiveRoom(ADMIN_USER, room.id)).rejects.toThrow(
      ConflictException,
    );

    // Audits recorded for create, conclude, archive
    expect(h.auditLogs.map((a) => a.action)).toEqual([
      ROUNDTABLE_CREATE_AUDIT_ACTION,
      ROUNDTABLE_CONCLUDE_AUDIT_ACTION,
      ROUNDTABLE_ARCHIVE_AUDIT_ACTION,
    ]);
  });

  it("remains fail-open when AuditService throws", async () => {
    const h = createHarness({ auditThrows: true });
    const created = await h.service.createRoom(ALICE, {
      title: "Audit Outage Resilience",
      topic: "Confirm fail-open audit path",
      participants: [
        { employeeId: EMP_SRE, roleLabel: "SRE", displayName: "SRE" },
        { employeeId: EMP_QA, roleLabel: "QA", displayName: "QA" },
      ],
    });
    const concluded = await h.service.concludeRoom(ALICE, created.id, {});
    expect(concluded.room.status).toBe("concluded");
  });

  it("validates DTO constraints via class-validator", async () => {
    const badCreate = plainToInstance(CreateRoundtableRoomDto, {
      title: "Invalid",
      topic: "Bad config",
      moderatorMode: "invalid_mode",
      maxRounds: 99,
      participants: [{ employeeId: "not-a-uuid", roleLabel: "" }],
    });
    const createErrors = await validate(badCreate);
    expect(createErrors.length).toBeGreaterThanOrEqual(3);

    const badQuery = plainToInstance(ListRoundtableRoomsQueryDto, {
      status: "unknown",
      limit: 500,
    });
    expect((await validate(badQuery)).length).toBeGreaterThanOrEqual(2);

    const badMsg = plainToInstance(PostRoundtableMessageDto, {
      content: "",
      stance: "hostile",
    });
    expect((await validate(badMsg)).length).toBeGreaterThanOrEqual(2);
  });
});
