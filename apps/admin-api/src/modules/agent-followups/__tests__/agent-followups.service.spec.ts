import { randomUUID } from "crypto";
import type { Repository } from "typeorm";

import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { AddAgentFollowupsAndWakes1790000000423 } from "../../../migrations/1790000000423-AddAgentFollowupsAndWakes";
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import { UserRole } from "../../users/entities/user.entity";
import { AgentFollowupTodosService } from "../agent-followup-todos.service";
import {
  DISMISSAL_DEDUPE_WINDOW_MS,
  HANDOVER_DEDUPE_WINDOW_MS,
  MAX_OPEN_WAKES_PER_SESSION,
  MAX_WAKE_DELAY_MS,
  MAX_WAKE_NOTE_LENGTH,
  MAX_WAKE_RELAYS,
  MIN_WAKE_DELAY_MS,
} from "../agent-followups.util";
import { AgentSelfWakeService } from "../agent-self-wake.service";
import type { AgentFollowupTodo } from "../entities/agent-followup-todo.entity";
import type { AgentFollowupTodoDismissal } from "../entities/agent-followup-todo-dismissal.entity";
import type { AgentSessionWake } from "../entities/agent-session-wake.entity";

const USER_A: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const USER_B: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const SESSION_A = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_A = "22222222-2222-4222-8222-222222222222";
const TRIGGER_A = "33333333-3333-4333-8333-333333333333";

function matchCriteria<T extends Record<string, any>>(
  row: T,
  where: Record<string, any> | undefined,
): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    const actual = row[key];
    if (
      expected &&
      typeof expected === "object" &&
      "_type" in expected &&
      "value" in expected
    ) {
      if (expected._type === "in" && Array.isArray(expected.value)) {
        if (!expected.value.includes(actual)) return false;
        continue;
      }
      if (expected._type === "moreThan") {
        if (!(Number(actual) > Number(expected.value))) return false;
        continue;
      }
    }
    if (actual !== expected) return false;
  }
  return true;
}

function makeInMemoryRepo<T extends { id: string }>(initial: T[] = []) {
  const rows: T[] = [...initial];
  const repo = {
    rows,
    create(partial: Partial<T>): T {
      return {
        id: partial.id ?? randomUUID(),
        ...partial,
      } as T;
    },
    async insert(entity: Partial<T>) {
      const id = entity.id ?? randomUUID();
      const row = { ...entity, id } as T;
      rows.push(row);
      return { identifiers: [{ id }] };
    },
    async find(opts?: { where?: Record<string, any> }): Promise<T[]> {
      return rows
        .filter((r) => matchCriteria(r as Record<string, any>, opts?.where))
        .map((r) => ({ ...r }));
    },
    async findOne(opts?: { where?: Record<string, any> }): Promise<T | null> {
      const found = rows.find((r) =>
        matchCriteria(r as Record<string, any>, opts?.where),
      );
      return found ? { ...found } : null;
    },
    async update(where: Record<string, any>, patch: Partial<T>) {
      let affected = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (matchCriteria(rows[i] as Record<string, any>, where)) {
          rows[i] = { ...rows[i], ...patch };
          affected += 1;
        }
      }
      return { affected };
    },
  };
  return repo as unknown as Repository<T> & { rows: T[] };
}

describe("AgentFollowupTodosService", () => {
  const baseNow = new Date("2026-12-26T12:00:00.000Z");

  function setup() {
    const todosRepo = makeInMemoryRepo<AgentFollowupTodo>();
    const dismissalsRepo = makeInMemoryRepo<AgentFollowupTodoDismissal>();
    const sessionsRepo = makeInMemoryRepo<AgentSession>([
      {
        id: SESSION_A,
        createdBy: `user:${USER_A.username}`,
        assignedToUserId: null,
      } as unknown as AgentSession,
    ]);
    const service = new AgentFollowupTodosService(
      todosRepo,
      dismissalsRepo,
      sessionsRepo,
      null,
    );
    return { service, todosRepo, dismissalsRepo, sessionsRepo };
  }

  it("creates todos, groups them cleanly, and strictly isolates owners", async () => {
    const { service } = setup();

    const created = await runOwnershipScope(async () => {
      const res = await service.create(
        USER_A,
        {
          title: "Renew staging TLS cert in 12 days",
          groupTitle: "TLS Hygiene",
          assigneeKind: "employee",
          employeeId: EMPLOYEE_A,
          sessionId: SESSION_A,
          triggerId: TRIGGER_A,
          dedupeKey: "tls:staging.example.com",
          linkUrl: "https://status.example.com/certs/staging",
        },
        baseNow,
      );
      expect(hasOwnershipAssertion("agent_followup_todo", "write")).toBe(true);
      return res;
    });

    expect(created.created).toBe(true);
    expect(created.item?.title).toBe("Renew staging TLS cert in 12 days");
    expect(created.item?.linkUrl).toBe(
      "https://status.example.com/certs/staging",
    );

    const listA = await service.list(USER_A, {
      grouped: true,
      employeeId: EMPLOYEE_A,
      assigneeKind: "employee",
    });
    expect(listA.total).toBe(1);
    expect(listA.groups).toHaveLength(1);
    expect(listA.groups[0].groupTitle).toBe("TLS Hygiene");
    expect(listA.counts.open).toBe(1);

    // User B sees nothing and gets 404 on User A's todo
    const listB = await service.list(USER_B, {});
    expect(listB.total).toBe(0);
    await expect(
      service.updateStatus(USER_B, created.item!.id, { status: "done" }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.list(USER_B, { ownerUserId: USER_A.id }),
    ).rejects.toMatchObject({ status: 403 });

    // Admin can inspect User A's todos
    const listAdmin = await service.list(ADMIN_USER, {
      ownerUserId: USER_A.id,
    });
    expect(listAdmin.total).toBe(1);
  });

  it("rejects non-https linkUrl values and embedded credentials", async () => {
    const { service } = setup();

    for (const badUrl of [
      "http://insecure.example.com",
      "javascript:alert(1)",
      "data:text/html,hi",
      "https://user:secret@example.com/path",
      "not-a-url",
    ]) {
      await expect(
        service.create(USER_A, { title: "Bad link", linkUrl: badUrl }, baseNow),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: "AGENT_FOLLOWUP_INVALID_LINK_URL",
      });
    }
  });

  it("deduplicates open items, enforces 14d handover suppression, and 30d dismissal suppression", async () => {
    const { service } = setup();

    const first = await service.create(
      USER_A,
      {
        title: "Review flaky task #42",
        dedupeKey: "flaky-task:42",
        triggerId: TRIGGER_A,
        employeeId: EMPLOYEE_A,
        sessionId: SESSION_A,
      },
      baseNow,
    );
    expect(first.created).toBe(true);

    // Duplicate while still open
    const dupOpen = await service.create(
      USER_A,
      {
        title: "Review flaky task #42",
        dedupeKey: "flaky-task:42",
        triggerId: TRIGGER_A,
      },
      new Date(baseNow.getTime() + 60_000),
    );
    expect(dupOpen.created).toBe(false);
    expect(dupOpen.skippedReason).toBe("already_open");

    // 1-click handover: returns prefill payload (never auto-sends) + 14d dedup
    const handover = await service.handover(
      USER_A,
      first.item!.id,
      {},
      baseNow,
    );
    expect(handover.employeeId).toBe(EMPLOYEE_A);
    expect(handover.sessionId).toBe(SESSION_A);
    expect(handover.prefillPrompt).toContain("Review flaky task #42");
    expect(handover.item.status).toBe("handed_over");
    expect(handover.suppressUntil).toBe(
      new Date(baseNow.getTime() + HANDOVER_DEDUPE_WINDOW_MS).toISOString(),
    );

    // Day 13: still suppressed
    const day13 = await service.create(
      USER_A,
      {
        title: "Review flaky task #42",
        dedupeKey: "flaky-task:42",
        triggerId: TRIGGER_A,
      },
      new Date(baseNow.getTime() + 13 * 24 * 60 * 60 * 1000),
    );
    expect(day13.created).toBe(false);
    expect(day13.skippedReason).toBe("suppressed_handed_over");

    // Day 15: window expired -> creates again
    const day15At = new Date(baseNow.getTime() + 15 * 24 * 60 * 60 * 1000);
    const day15 = await service.create(
      USER_A,
      {
        title: "Review flaky task #42",
        dedupeKey: "flaky-task:42",
        triggerId: TRIGGER_A,
      },
      day15At,
    );
    expect(day15.created).toBe(true);

    // Soft-dismiss -> 30d suppression
    const dismissed = await service.softDismiss(
      USER_A,
      day15.item!.id,
      day15At,
    );
    expect(dismissed.deleted).toBe(true);
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.suppressUntil).toBe(
      new Date(day15At.getTime() + DISMISSAL_DEDUPE_WINDOW_MS).toISOString(),
    );

    // 29 days later -> suppressed
    const day29 = await service.create(
      USER_A,
      {
        title: "Review flaky task #42",
        dedupeKey: "flaky-task:42",
        triggerId: TRIGGER_A,
      },
      new Date(day15At.getTime() + 29 * 24 * 60 * 60 * 1000),
    );
    expect(day29.created).toBe(false);
    expect(day29.skippedReason).toBe("suppressed_dismissed");

    // 31 days later -> allowed again
    const day31 = await service.create(
      USER_A,
      {
        title: "Review flaky task #42",
        dedupeKey: "flaky-task:42",
        triggerId: TRIGGER_A,
      },
      new Date(day15At.getTime() + 31 * 24 * 60 * 60 * 1000),
    );
    expect(day31.created).toBe(true);
  });
});

describe("AgentSelfWakeService", () => {
  const baseNow = new Date("2026-12-26T12:00:00.000Z");

  function setup(isLeader = true) {
    const wakesRepo = makeInMemoryRepo<AgentSessionWake>();
    const sessionsRepo = makeInMemoryRepo<AgentSession>([
      {
        id: SESSION_A,
        createdBy: `user:${USER_A.username}`,
        assignedToUserId: null,
      } as unknown as AgentSession,
    ]);
    const leaderGate = { isLeader } as LeaderGateService;
    const service = new AgentSelfWakeService(
      wakesRepo,
      sessionsRepo,
      leaderGate,
      null,
    );
    return { service, wakesRepo, sessionsRepo };
  }

  it("enforces delay bounds [1m..30d], note length cap, and session ownership", async () => {
    const { service } = setup();

    await expect(
      service.scheduleWake(
        USER_A,
        { sessionId: SESSION_A, delaySeconds: 59, note: "too soon" },
        baseNow,
      ),
    ).rejects.toMatchObject({
      status: 400,
      errorCode: "AGENT_WAKE_DELAY_OUT_OF_RANGE",
    });

    await expect(
      service.scheduleWake(
        USER_A,
        {
          sessionId: SESSION_A,
          wakeAt: new Date(
            baseNow.getTime() + MAX_WAKE_DELAY_MS + 1000,
          ).toISOString(),
          note: "too far",
        },
        baseNow,
      ),
    ).rejects.toMatchObject({
      status: 400,
      errorCode: "AGENT_WAKE_DELAY_OUT_OF_RANGE",
    });

    await expect(
      service.scheduleWake(
        USER_A,
        {
          sessionId: SESSION_A,
          delayMinutes: 15,
          note: "x".repeat(MAX_WAKE_NOTE_LENGTH + 1),
        },
        baseNow,
      ),
    ).rejects.toMatchObject({
      status: 400,
      errorCode: "AGENT_WAKE_INVALID_INPUT",
    });

    // Cross-user schedule rejected with 404
    await expect(
      service.scheduleWake(
        USER_B,
        { sessionId: SESSION_A, delayMinutes: 15, note: "hijack" },
        baseNow,
      ),
    ).rejects.toMatchObject({
      status: 404,
      errorCode: "AGENT_WAKE_SESSION_NOT_FOUND",
    });

    // Exact lower and upper boundaries succeed
    const minWake = await runOwnershipScope(async () => {
      const res = await service.scheduleWake(
        USER_A,
        {
          sessionId: SESSION_A,
          wakeAt: new Date(baseNow.getTime() + MIN_WAKE_DELAY_MS).toISOString(),
          note: "min boundary",
        },
        baseNow,
      );
      expect(hasOwnershipAssertion("agent_session_wake", "write")).toBe(true);
      return res;
    });
    expect(minWake.relayCount).toBe(1);

    const maxWake = await service.scheduleWake(
      USER_A,
      {
        sessionId: SESSION_A,
        wakeAt: new Date(baseNow.getTime() + MAX_WAKE_DELAY_MS).toISOString(),
        note: "max boundary",
      },
      baseNow,
    );
    expect(maxWake.relayCount).toBe(2);
  });

  it("enforces max 5 open wakes per session and allows re-scheduling after cancel", async () => {
    const { service } = setup();

    const scheduledIds: string[] = [];
    for (let i = 0; i < MAX_OPEN_WAKES_PER_SESSION; i += 1) {
      const wake = await service.scheduleWake(
        USER_A,
        {
          sessionId: SESSION_A,
          delayMinutes: 10 + i,
          note: `check #${i + 1}`,
        },
        baseNow,
      );
      scheduledIds.push(wake.id);
    }

    await expect(
      service.scheduleWake(
        USER_A,
        { sessionId: SESSION_A, delayMinutes: 30, note: "6th open wake" },
        baseNow,
      ),
    ).rejects.toMatchObject({
      status: 409,
      errorCode: "AGENT_WAKE_OPEN_LIMIT_EXCEEDED",
    });

    const cancelled = await service.cancelWake(
      USER_A,
      scheduledIds[0],
      baseNow,
    );
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.item.status).toBe("cancelled");

    const replacement = await service.scheduleWake(
      USER_A,
      { sessionId: SESSION_A, delayMinutes: 35, note: "after cancel" },
      baseNow,
    );
    expect(replacement.status).toBe("scheduled");
  });

  it("mathematically blocks relay #25 and resets cleanly only after human resetRelayStreak", async () => {
    const { service, wakesRepo } = setup();
    let cursor = new Date(baseNow.getTime());

    for (let relay = 1; relay <= MAX_WAKE_RELAYS; relay += 1) {
      const scheduled = await service.scheduleWake(
        USER_A,
        {
          sessionId: SESSION_A,
          delayMinutes: 15,
          note: `relay #${relay}`,
        },
        cursor,
      );
      expect(scheduled.relayCount).toBe(relay);

      cursor = new Date(cursor.getTime() + 15 * 60 * 1000);
      const fired = await service.collectDueWakes(cursor);
      expect(fired).toHaveLength(1);
      expect(fired[0].id).toBe(scheduled.id);
      expect(fired[0].status).toBe("fired");
    }

    // 25th consecutive self-wake MUST be blocked
    await expect(
      service.scheduleWake(
        USER_A,
        { sessionId: SESSION_A, delayMinutes: 15, note: "relay #25" },
        cursor,
      ),
    ).rejects.toMatchObject({
      status: 409,
      errorCode: "AGENT_WAKE_RELAY_CAP_EXCEEDED",
    });

    const blockedMarkers = wakesRepo.rows.filter(
      (r) => r.status === "blocked_cap",
    );
    expect(blockedMarkers).toHaveLength(1);

    // Human message resets relay streak
    const resetRes = await service.resetRelayStreak(USER_A, SESSION_A, cursor);
    expect(resetRes.reset).toBe(true);
    expect(resetRes.currentRelayCount).toBe(0);
    expect(resetRes.affectedRows).toBeGreaterThan(0);

    // Next self-wake starts fresh at relayCount = 1
    const fresh = await service.scheduleWake(
      USER_A,
      { sessionId: SESSION_A, delayMinutes: 15, note: "post-human relay #1" },
      cursor,
    );
    expect(fresh.relayCount).toBe(1);
  });

  it("collectDueWakesAsLeader skips when instance is not cron leader", async () => {
    const { service } = setup(false);

    await service.scheduleWake(
      USER_A,
      { sessionId: SESSION_A, delayMinutes: 5, note: "leader gated" },
      baseNow,
    );

    const skipped = await service.collectDueWakesAsLeader(
      new Date(baseNow.getTime() + 10 * 60 * 1000),
    );
    expect(skipped).toEqual([]);
  });

  it("unwraps PostgreSQL [rows, count] and [[], 0] tuples in collectDueWakes SQL path", async () => {
    const rawRow = {
      id: "aaaa1111-1111-4111-8111-111111111111",
      session_id: SESSION_A,
      owner_user_id: USER_A.id,
      employee_id: null,
      wake_at: baseNow.toISOString(),
      note: "PG tuple unwrap regression",
      relay_count: 2,
      status: "fired" as const,
      fired_at: baseNow.toISOString(),
      error_message: null,
      created_at: baseNow.toISOString(),
      updated_at: baseNow.toISOString(),
    };

    let nextReturning: unknown = [[rawRow], 1];
    const emQuery = jest.fn(async (sql: string) => {
      if (sql.includes("RETURNING w.*")) {
        return nextReturning;
      }
      return [[], 0];
    });
    const sqlWakesRepo = {
      manager: {
        query: emQuery,
        transaction: jest.fn(
          async <T>(cb: (em: { query: typeof emQuery }) => Promise<T>) =>
            cb({ query: emQuery }),
        ),
      },
    };
    const svc = new AgentSelfWakeService(sqlWakesRepo as never);

    // PG UPDATE ... RETURNING returns [rows, count]
    const claimed = await svc.collectDueWakes(baseNow, { limit: 10 });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({
      id: rawRow.id,
      sessionId: SESSION_A,
      ownerUserId: USER_A.id,
      note: "PG tuple unwrap regression",
      relayCount: 2,
      status: "fired",
    });

    // PG UPDATE ... RETURNING with 0 rows returns [[], 0] — must NOT return bogus elements
    nextReturning = [[], 0];
    const empty = await svc.collectDueWakes(baseNow, { limit: 10 });
    expect(empty).toEqual([]);
  });
});

describe("AddAgentFollowupsAndWakes1790000000423 migration", () => {
  it("symmetrically creates and drops all 3 tables and 8 indexes", async () => {
    const migration = new AddAgentFollowupsAndWakes1790000000423();
    expect(migration.name).toBe("AddAgentFollowupsAndWakes1790000000423");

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

    const createdTables = upSql
      .map((s) => s.match(/CREATE TABLE IF NOT EXISTS "([^"]+)"/)?.[1])
      .filter(Boolean);
    const droppedTables = downSql
      .map((s) => s.match(/DROP TABLE IF EXISTS "([^"]+)"/)?.[1])
      .filter(Boolean);

    const createdIndexes = upSql
      .map((s) => s.match(/CREATE INDEX IF NOT EXISTS "([^"]+)"/)?.[1])
      .filter(Boolean);
    const droppedIndexes = downSql
      .map((s) => s.match(/DROP INDEX IF EXISTS "([^"]+)"/)?.[1])
      .filter(Boolean);

    expect(createdTables).toEqual([
      "agent_followup_todos",
      "agent_followup_todo_dismissals",
      "agent_session_wakes",
    ]);
    expect(droppedTables).toEqual([...createdTables].reverse());
    expect(createdIndexes).toHaveLength(8);
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());
  });
});
