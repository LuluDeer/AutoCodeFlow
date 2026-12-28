import type { DataSource } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
  CONFIDENTIAL_DOC_REDACTION_NOTICE,
  SENSITIVE_MEMORY_REDACTION_NOTICE,
} from "../active-memory-recall.types";
import { ActiveMemoryRecallService } from "../active-memory-recall.service";

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

function makeMockDataSource(
  handler: (sql: string, params: unknown[]) => Promise<unknown[]> | unknown[],
): { dataSource: DataSource; calls: RecordedQuery[] } {
  const calls: RecordedQuery[] = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return handler(sql, params);
    }),
  } as unknown as DataSource;
  return { dataSource, calls };
}

const USER_VIEWER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN_VIEWER: AuthUser = {
  id: 1,
  username: "root",
  email: "root@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

describe("ActiveMemoryRecallService (BE-10)", () => {
  it("skips all DB queries when intent gate returns skip (high overlap or non-interactive)", async () => {
    const { dataSource, calls } = makeMockDataSource(() => []);
    const service = new ActiveMemoryRecallService(dataSource);

    const highOverlap = await service.preview(USER_VIEWER, {
      userMessage: "上周我们之前决定的 Redis 方案是什么？",
      flatOverlapScore: 0.62,
      turnKind: "chat",
    });
    expect(highOverlap.decision).toBe("skip");
    expect(highOverlap.reason).toBe("flat_overlap_sufficient");
    expect(highOverlap.capsuleText).toBe("");
    expect(highOverlap.capsuleTokens).toBe(0);
    expect(highOverlap.citations).toEqual([]);
    expect(calls).toHaveLength(0);

    const cronTurn = await service.preview(USER_VIEWER, {
      userMessage: "last week previously agreed workaround we used",
      flatOverlapScore: 0.0,
      turnKind: "cron",
    });
    expect(cronTurn.decision).toBe("skip");
    expect(cronTurn.reason).toBe("non_interactive_turn");
    expect(calls).toHaveLength(0);
  });

  it("executes parameterized RBAC-scoped recall across memory, agent_sessions, and kb_docs and redacts confidential/sensitive rows", async () => {
    const grantedEmpId = "11111111-1111-4111-8111-111111111111";
    const projectId = "22222222-2222-4222-8222-222222222222";
    const confidentialSecret = "TOP_SECRET_PAYROLL_API_KEY_99999";
    const sensitiveSecret = "PRIVATE_SALARY_NUMBER_88888";

    const { dataSource, calls } = makeMockDataSource((sql) => {
      if (sql.includes('FROM "employee_grant"')) {
        return [{ employeeId: grantedEmpId }];
      }
      if (sql.includes('FROM "project_members"')) {
        return [{ projectId }];
      }
      if (sql.includes('FROM "memory"')) {
        return [
          {
            id: "mem-1",
            employeeId: grantedEmpId,
            scope: "private",
            kind: "experience",
            content:
              "Redis cluster failover workaround: raise maxclients and pin primary shard in prod-eu.",
            sensitivity: "internal",
            tags: "redis,prod-eu",
            importance: 0.9,
            updatedAt: "2026-12-20T08:00:00.000Z",
          },
          {
            id: "mem-2",
            employeeId: grantedEmpId,
            scope: "private",
            kind: "fact",
            content: `Sensitive record ${sensitiveSecret} for redis audit`,
            sensitivity: "sensitive",
            tags: "redis",
            importance: 0.85,
            updatedAt: "2026-12-19T08:00:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            id: "sess-1",
            kind: "incident",
            status: "succeeded",
            title: "prod-eu Redis latency incident triage",
            summary:
              "Applied connection-pool cap workaround to stabilize Redis cluster latency.",
            updatedAt: "2026-12-21T09:00:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "kb_docs"')) {
        return [
          {
            id: "kb-public",
            title: "Redis Failover Playbook",
            content:
              "Standard workaround for prod-eu Redis latency spike is controlled read-replica shift.",
            sensitivity: "internal",
            updatedAt: "2026-12-18T10:00:00.000Z",
          },
          {
            id: "kb-conf",
            title: "Confidential Redis Incident Postmortem",
            content: `Confidential details: ${confidentialSecret} in Redis cluster`,
            sensitivity: "confidential",
            updatedAt: "2026-12-22T10:00:00.000Z",
          },
        ];
      }
      return [];
    });

    const service = new ActiveMemoryRecallService(dataSource);
    const res = await service.preview(USER_VIEWER, {
      userMessage:
        "What was the workaround we used for the earlier incident on prod-eu Redis?",
      flatOverlapScore: 0.12,
      turnKind: "chat",
    });

    expect(res.decision).toBe("escalate");
    expect(res.reason).toBe("deep_recall_triggered");
    expect(res.intentSignals).toEqual([
      "workaround we used",
      "earlier incident",
    ]);
    expect(res.degradedSources).toEqual([]);
    expect(res.capsuleTokens).toBeGreaterThan(0);
    expect(res.capsuleTokens).toBeLessThanOrEqual(
      ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
    );
    expect(res.capsuleText).toContain("<active-memory-capsule ");
    expect(res.capsuleText).toContain("</active-memory-capsule>");

    // Confidential KB doc & sensitive memory raw contents MUST NEVER leak.
    expect(res.capsuleText).not.toContain(confidentialSecret);
    expect(res.capsuleText).not.toContain(sensitiveSecret);

    const confCitation = res.citations.find((c) => c.id === "kb-conf");
    expect(confCitation).toBeDefined();
    expect(confCitation?.redacted).toBe(true);
    expect(confCitation?.sensitivity).toBe("confidential");
    expect(confCitation?.snippet).toBe(CONFIDENTIAL_DOC_REDACTION_NOTICE);

    const sensitiveCitation = res.citations.find((c) => c.id === "mem-2");
    expect(sensitiveCitation).toBeDefined();
    expect(sensitiveCitation?.redacted).toBe(true);
    expect(sensitiveCitation?.snippet).toBe(SENSITIVE_MEMORY_REDACTION_NOTICE);

    // Verify parameterized RBAC predicates in SQL for non-ADMIN viewer.
    const memorySql = calls.find((c) => c.sql.includes('FROM "memory"'));
    expect(memorySql?.sql).toContain(
      'm."scope" = \'private\' AND m."owner_user_id" = $1',
    );
    expect(memorySql?.sql).toContain(
      'm."employee_id" = ANY(CAST($2 AS uuid[]))',
    );
    expect(memorySql?.params[0]).toBe(42);
    expect(memorySql?.params[1]).toEqual([grantedEmpId]);

    const sessionSql = calls.find((c) =>
      c.sql.includes('FROM "agent_sessions"'),
    );
    expect(sessionSql?.sql).toContain(
      's."createdBy" = ANY(CAST($1 AS text[]))',
    );
    expect(sessionSql?.sql).toContain('s."assignedToUserId" = $2');
    expect(sessionSql?.params[0]).toEqual(
      expect.arrayContaining(["alice", "user:alice", "42", "user:42"]),
    );
    expect(sessionSql?.params[1]).toBe(42);

    const kbSql = calls.find((c) => c.sql.includes('FROM "kb_docs"'));
    expect(kbSql?.sql).toContain('d."archivedAt" IS NULL');
    expect(kbSql?.sql).toContain('d."ownerUserId" = $1');
    expect(kbSql?.sql).toContain('d."aclUserIds" @> CAST($2 AS jsonb)');
    expect(kbSql?.sql).toContain('d."projectId" = ANY(CAST($3 AS uuid[]))');
    expect(kbSql?.params[0]).toBe(42);
    expect(kbSql?.params[1]).toBe("[42]");
    expect(kbSql?.params[2]).toEqual([projectId]);
  });

  it("escapes LIKE wildcards (% and _) and enforces D-41 private isolation even for ADMIN", async () => {
    const { dataSource, calls } = makeMockDataSource(() => []);
    const service = new ActiveMemoryRecallService(dataSource);

    await service.preview(ADMIN_VIEWER, {
      userMessage: "上次我们之前讨论的 100%_cpu_spike 怎么解决的？",
      flatOverlapScore: 0.05,
      turnKind: "employee_chat",
    });

    const memorySql = calls.find((c) => c.sql.includes('FROM "memory"'));
    expect(memorySql).toBeDefined();
    // ADMIN still only reads own private memory + team/role (never arbitrary users' private rows)
    expect(memorySql?.sql).toContain(
      'm."scope" = \'private\' AND m."owner_user_id" = $1',
    );
    expect(memorySql?.params[0]).toBe(1);
    expect(
      memorySql?.params.some(
        (p) => typeof p === "string" && p.includes("100\\%\\_cpu\\_spike"),
      ),
    ).toBe(true);
  });

  it("fails open gracefully when one or more tables are missing (PG 42P01)", async () => {
    const missingTableError = Object.assign(
      new Error('relation "kb_docs" does not exist'),
      { code: "42P01" },
    );

    const { dataSource } = makeMockDataSource((sql) => {
      if (sql.includes('FROM "employee_grant"')) {
        throw Object.assign(
          new Error('relation "employee_grant" does not exist'),
          {
            code: "42P01",
          },
        );
      }
      if (sql.includes('FROM "kb_docs"')) {
        throw missingTableError;
      }
      if (sql.includes('FROM "agent_sessions"')) {
        throw new Error('relation "agent_sessions" does not exist');
      }
      if (sql.includes('FROM "memory"')) {
        return [
          {
            id: "mem-only",
            employeeId: "11111111-1111-4111-8111-111111111111",
            scope: "private",
            kind: "fact",
            content: "Last week we decided to keep canary rollout at 10%.",
            sensitivity: "internal",
            importance: 0.8,
            updatedAt: "2026-12-20T12:00:00.000Z",
          },
        ];
      }
      return [];
    });

    const service = new ActiveMemoryRecallService(dataSource);
    const res = await service.preview(USER_VIEWER, {
      userMessage: "What did we decide last week about canary rollout?",
      flatOverlapScore: 0.1,
    });

    expect(res.decision).toBe("escalate");
    expect(res.degradedSources).toEqual(["agent_sessions", "kb_docs"]);
    expect(res.citations).toHaveLength(1);
    expect(res.citations[0].id).toBe("mem-only");
    expect(res.capsuleText).toContain("canary rollout");
  });

  it("fails open when DataSource is absent and fails closed when non-ADMIN lacks provable userId", async () => {
    const noDbService = new ActiveMemoryRecallService(null);
    const degraded = await noDbService.preview(USER_VIEWER, {
      userMessage: "上次故障复盘结论是什么？",
      flatOverlapScore: 0.0,
    });
    expect(degraded.decision).toBe("escalate");
    expect(degraded.degradedSources).toEqual([
      "memory",
      "agent_sessions",
      "kb_docs",
    ]);
    expect(degraded.citations).toEqual([]);

    const { dataSource, calls } = makeMockDataSource(() => []);
    const service = new ActiveMemoryRecallService(dataSource);
    const invalidUser = {
      id: Number.NaN,
      username: "",
      role: UserRole.USER,
    } as unknown as AuthUser;
    const closed = await service.preview(invalidUser, {
      userMessage: "上次故障复盘结论是什么？",
      flatOverlapScore: 0.0,
    });
    expect(closed.citations).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("enforces strict <= 500-token capsule ceiling even with verbose citations across all sources", async () => {
    const verboseText =
      "Detailed incident postmortem for prod-eu Redis failover protocol and cache invalidation steps. ".repeat(
        40,
      );
    const { dataSource } = makeMockDataSource((sql) => {
      if (sql.includes('FROM "memory"')) {
        return Array.from({ length: 6 }, (_, i) => ({
          id: `mem-${i}`,
          scope: "team",
          kind: "episode",
          content: verboseText,
          sensitivity: "internal",
          importance: 0.9,
          updatedAt: "2026-12-20T00:00:00.000Z",
        }));
      }
      if (sql.includes('FROM "kb_docs"')) {
        return Array.from({ length: 6 }, (_, i) => ({
          id: `kb-${i}`,
          title: `Long Runbook ${i}`,
          content: verboseText,
          sensitivity: "internal",
          updatedAt: "2026-12-20T00:00:00.000Z",
        }));
      }
      return [];
    });

    const service = new ActiveMemoryRecallService(dataSource);
    const res = await service.preview(ADMIN_VIEWER, {
      userMessage: "last week earlier incident Redis failover",
      flatOverlapScore: 0.05,
      maxCitations: 12,
      maxCapsuleTokens: 500,
    });

    expect(res.capsuleTokens).toBeLessThanOrEqual(
      ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
    );
    expect(res.capsuleTokens).toBeGreaterThan(0);
  });
});
