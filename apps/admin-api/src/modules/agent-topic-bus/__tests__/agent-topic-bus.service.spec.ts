// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1111 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
import { randomUUID } from "crypto";
import {
  getMetadataArgsStorage,
  type DataSource,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { DomainEventName } from "../../../common/events/domain-events";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { AddAgentTopicSubscriptions1790000000432 } from "../../../migrations/1790000000432-AddAgentTopicSubscriptions";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { AgentTopicBusController } from "../agent-topic-bus.controller";
import {
  AGENT_TOPIC_BUS_AUDIT_RESOURCE,
  AGENT_TOPIC_BUS_DISPATCH_EVENT,
  AgentTopicBusService,
  type AgentTopicDispatchedEventPayload,
} from "../agent-topic-bus.service";
import { AgentTopicSubscription } from "../entities/agent-topic-subscription.entity";
import {
  BoundedTopicCooldownTracker,
  checkCascadeDepthAllowed,
  clampMaxCascadeDepth,
  evaluateCascadeAndCooldown,
  evaluateTopicFilterRules,
  getSafeTopicPathValue,
  isValidTopicName,
  isValidTopicPattern,
  matchTopicPattern,
  renderTopicPromptPreview,
  TOPIC_MAX_COOLDOWN_ENTRIES,
  validateTopicFilterRules,
} from "../topic-matcher.util";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 99,
  username: "dev-user",
  email: "dev-user@example.com",
  role: UserRole.USER,
  isActive: true,
};

const TARGET_EMPLOYEE_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_SOP_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_TASK_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function cloneRow(row: AgentTopicSubscription): AgentTopicSubscription {
  return {
    ...row,
    filterRules: Array.isArray(row.filterRules)
      ? row.filterRules.map((r) => ({
          ...r,
          ...(Array.isArray(r.value) ? { value: [...r.value] } : {}),
        }))
      : [],
    lastMatchedAt: row.lastMatchedAt
      ? new Date(row.lastMatchedAt.getTime())
      : null,
    createdAt: new Date(row.createdAt.getTime()),
    updatedAt: new Date(row.updatedAt.getTime()),
  };
}

function createHarness(options?: {
  memberProjectsByUser?: Record<number, string[]>;
  omitDataSource?: boolean;
}) {
  const store = new Map<string, AgentTopicSubscription>();
  const auditLogs: AuditLogPayload[] = [];
  const eventBus = new DomainEventBus();
  const emittedEvents: AgentTopicDispatchedEventPayload[] = [];
  const memberProjectsByUser = options?.memberProjectsByUser ?? {};
  const executedMemberQueries: Array<{ sql: string; params: unknown[] }> = [];

  eventBus.on<AgentTopicDispatchedEventPayload>(
    AGENT_TOPIC_BUS_DISPATCH_EVENT as unknown as DomainEventName,
    (payload) => {
      emittedEvents.push(payload);
    },
  );

  const repo = {
    create(partial: Partial<AgentTopicSubscription>): AgentTopicSubscription {
      const now = new Date();
      return {
        id: partial.id ?? randomUUID(),
        name: partial.name ?? "",
        description: partial.description ?? null,
        projectId: partial.projectId ?? null,
        topicPattern: partial.topicPattern ?? "",
        filterRules: partial.filterRules ?? [],
        targetKind: partial.targetKind ?? "employee",
        targetId: partial.targetId ?? TARGET_EMPLOYEE_ID,
        sessionStrategy: partial.sessionStrategy ?? "new",
        promptTemplate: partial.promptTemplate ?? null,
        maxCascadeDepth: partial.maxCascadeDepth ?? 3,
        cooldownSec: partial.cooldownSec ?? 60,
        enabled: partial.enabled ?? true,
        lastMatchedAt: partial.lastMatchedAt ?? null,
        matchCount: partial.matchCount ?? 0,
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    async save(
      entity: AgentTopicSubscription,
    ): Promise<AgentTopicSubscription> {
      const existing = store.get(entity.id);
      const now = new Date();
      const saved = cloneRow({
        ...entity,
        createdAt: existing ? existing.createdAt : (entity.createdAt ?? now),
        updatedAt: now,
      });
      store.set(saved.id, saved);
      return cloneRow(saved);
    },
    async findOne(opts: {
      where?: { id?: string };
    }): Promise<AgentTopicSubscription | null> {
      const id = opts?.where?.id;
      if (!id) return null;
      const found = store.get(id);
      return found ? cloneRow(found) : null;
    },
    async remove(
      entity: AgentTopicSubscription,
    ): Promise<AgentTopicSubscription> {
      store.delete(entity.id);
      return entity;
    },
    createQueryBuilder(alias?: string) {
      if (!alias) {
        // Update QueryBuilder for atomic match_count increment
        let targetId: string | undefined;
        let matchedAt: Date = new Date();
        const updateBuilder = {
          update() {
            return updateBuilder;
          },
          set(values: { lastMatchedAt?: Date; updatedAt?: Date }) {
            if (values.lastMatchedAt instanceof Date) {
              matchedAt = values.lastMatchedAt;
            }
            return updateBuilder;
          },
          where(_clause: string, params: { id?: string }) {
            targetId = params.id;
            return updateBuilder;
          },
          async execute() {
            if (targetId && store.has(targetId)) {
              const row = store.get(targetId)!;
              row.matchCount = (row.matchCount ?? 0) + 1;
              row.lastMatchedAt = new Date(matchedAt.getTime());
              row.updatedAt = new Date(matchedAt.getTime());
            }
            return { affected: targetId && store.has(targetId) ? 1 : 0 };
          },
        };
        return updateBuilder;
      }

      // Select QueryBuilder
      const predicates: Array<(row: AgentTopicSubscription) => boolean> = [];
      let orderField: "updated_at" | "created_at" = "updated_at";
      let orderDir: "ASC" | "DESC" = "DESC";
      let takeLimit: number | undefined;
      let skipOffset = 0;

      const applyClause = (
        clause: string,
        params?: Record<string, unknown>,
      ) => {
        if (
          clause.includes(
            "sub.project_id IS NULL OR sub.project_id IN (:...memberProjectIds)",
          )
        ) {
          const pids = (params?.memberProjectIds as string[]) ?? [];
          predicates.push(
            (r) =>
              r.projectId === null ||
              (r.projectId !== null && pids.includes(r.projectId)),
          );
        } else if (
          clause.includes(
            "sub.project_id IS NULL OR sub.project_id = :projectId",
          )
        ) {
          const pid = params?.projectId as string;
          predicates.push((r) => r.projectId === null || r.projectId === pid);
        } else if (clause.trim() === "sub.project_id IS NULL") {
          predicates.push((r) => r.projectId === null);
        } else if (clause.includes("sub.project_id = :projectId")) {
          const pid = params?.projectId as string;
          predicates.push((r) => r.projectId === pid);
        } else if (clause.includes("sub.enabled = :enabled")) {
          const en = params?.enabled as boolean;
          predicates.push((r) => r.enabled === en);
        } else if (clause.includes("sub.target_kind = :targetKind")) {
          const tk = params?.targetKind as string;
          predicates.push((r) => r.targetKind === tk);
        } else if (clause.includes("ILIKE :pattern")) {
          const raw = String(params?.pattern ?? "")
            .replace(/^%/, "")
            .replace(/%$/, "")
            .replace(/\\([%_\\])/g, "$1")
            .toLowerCase();
          predicates.push(
            (r) =>
              r.topicPattern.toLowerCase().includes(raw) ||
              r.name.toLowerCase().includes(raw),
          );
        }
      };

      const selectBuilder = {
        where(clause: string, params?: Record<string, unknown>) {
          applyClause(clause, params);
          return selectBuilder;
        },
        andWhere(clause: string, params?: Record<string, unknown>) {
          applyClause(clause, params);
          return selectBuilder;
        },
        orderBy(field: string, dir: "ASC" | "DESC" = "ASC") {
          orderField = field.includes("created_at")
            ? "created_at"
            : "updated_at";
          orderDir = dir;
          return selectBuilder;
        },
        addOrderBy() {
          return selectBuilder;
        },
        take(n: number) {
          takeLimit = n;
          return selectBuilder;
        },
        skip(n: number) {
          skipOffset = n;
          return selectBuilder;
        },
        async getMany(): Promise<AgentTopicSubscription[]> {
          const rows = Array.from(store.values())
            .filter((r) => predicates.every((fn) => fn(r)))
            .sort((a, b) => {
              const av =
                orderField === "created_at"
                  ? a.createdAt.getTime()
                  : a.updatedAt.getTime();
              const bv =
                orderField === "created_at"
                  ? b.createdAt.getTime()
                  : b.updatedAt.getTime();
              if (av !== bv) return orderDir === "ASC" ? av - bv : bv - av;
              return a.id.localeCompare(b.id);
            });
          const sliced =
            takeLimit !== undefined
              ? rows.slice(skipOffset, skipOffset + takeLimit)
              : rows.slice(skipOffset);
          return sliced.map(cloneRow);
        },
        async getManyAndCount(): Promise<[AgentTopicSubscription[], number]> {
          const filtered = Array.from(store.values())
            .filter((r) => predicates.every((fn) => fn(r)))
            .sort((a, b) => {
              const av =
                orderField === "created_at"
                  ? a.createdAt.getTime()
                  : a.updatedAt.getTime();
              const bv =
                orderField === "created_at"
                  ? b.createdAt.getTime()
                  : b.updatedAt.getTime();
              if (av !== bv) return orderDir === "ASC" ? av - bv : bv - av;
              return a.id.localeCompare(b.id);
            });
          const sliced =
            takeLimit !== undefined
              ? filtered.slice(skipOffset, skipOffset + takeLimit)
              : filtered.slice(skipOffset);
          return [sliced.map(cloneRow), filtered.length];
        },
      };

      return selectBuilder;
    },
  } as unknown as Repository<AgentTopicSubscription>;

  const audit = {
    async log(payload: AuditLogPayload): Promise<void> {
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const dataSource = options?.omitDataSource
    ? null
    : ({
        async query(sql: string, params: unknown[] = []) {
          executedMemberQueries.push({ sql, params });
          if (sql.includes('FROM "project_members"')) {
            const uid = Number(params[0]);
            const projectIds = memberProjectsByUser[uid] ?? [];
            return projectIds.map((projectId) => ({ projectId }));
          }
          return [];
        },
      } as unknown as DataSource);

  const service = new AgentTopicBusService(repo, audit, eventBus, dataSource);
  return {
    service,
    store,
    auditLogs,
    eventBus,
    emittedEvents,
    executedMemberQueries,
  };
}

describe("Migration 1790000000432-AddAgentTopicSubscriptions & Entity Invariants", () => {
  it("runs symmetric up()/down(), uses integer created_by, avoids CONCURRENTLY, and has no @Index on entity", async () => {
    const migration = new AddAgentTopicSubscriptions1790000000432();
    expect(migration.name).toBe("AddAgentTopicSubscriptions1790000000432");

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

    const combinedUp = upSql.join("\n");
    const combinedDown = downSql.join("\n");

    expect(combinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_topic_subscriptions"',
    );
    expect(combinedUp).toContain('"created_by" integer NULL');
    expect(combinedUp).not.toMatch(/"created_by"\s+uuid/i);
    expect(combinedUp).not.toMatch(/CONCURRENTLY/i);
    expect(combinedDown).toContain(
      'DROP TABLE IF EXISTS "agent_topic_subscriptions"',
    );

    // Every index created in up() must be dropped in down().
    const createdIndexes = Array.from(
      combinedUp.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/g,
      ),
      (m) => m[1],
    );
    expect(createdIndexes.length).toBeGreaterThanOrEqual(4);
    for (const idxName of createdIndexes) {
      expect(combinedDown).toContain(`DROP INDEX IF EXISTS "${idxName}"`);
    }

    // Entity must not declare @Index (all indexes live exclusively in migration DDL).
    const entityIndices = getMetadataArgsStorage().indices.filter(
      (i) => i.target === AgentTopicSubscription,
    );
    expect(entityIndices).toHaveLength(0);
  });
});

describe("topic-matcher.util — Dot-Wildcard Matching, Filters, Cascade & Cooldown", () => {
  it("matches exact topics, single-segment *, trailing .*, and ** globstar accurately", () => {
    // Exact
    expect(matchTopicPattern("execution.failed", "execution.failed")).toBe(
      true,
    );
    expect(matchTopicPattern("execution.failed", "execution.completed")).toBe(
      false,
    );

    // Non-trailing single-segment *
    expect(matchTopicPattern("ops.*.alert", "ops.db.alert")).toBe(true);
    expect(matchTopicPattern("ops.*.alert", "ops.db.prod.alert")).toBe(false);
    expect(matchTopicPattern("ops.*.alert", "ops.alert")).toBe(false);
    expect(matchTopicPattern("*", "heartbeat")).toBe(true);
    expect(matchTopicPattern("*", "heartbeat.ok")).toBe(false);

    // Trailing .* matches 1 or more remaining segments
    expect(matchTopicPattern("ops.incident.*", "ops.incident.opened")).toBe(
      true,
    );
    expect(
      matchTopicPattern("ops.incident.*", "ops.incident.db.failover"),
    ).toBe(true);
    expect(matchTopicPattern("ops.incident.*", "ops.incident")).toBe(false);
    expect(matchTopicPattern("deployment.*", "deployment.completed")).toBe(
      true,
    );
    expect(
      matchTopicPattern("deployment.*", "deployment.canary.rolled_back"),
    ).toBe(true);

    // Globstar ** matches 0 or more segments
    expect(matchTopicPattern("deployment.**", "deployment")).toBe(true);
    expect(matchTopicPattern("deployment.**", "deployment.completed")).toBe(
      true,
    );
    expect(
      matchTopicPattern("deployment.**", "deployment.prod.canary.failed"),
    ).toBe(true);
    expect(matchTopicPattern("ops.**.resolved", "ops.resolved")).toBe(true);
    expect(matchTopicPattern("ops.**.resolved", "ops.db.resolved")).toBe(true);
    expect(
      matchTopicPattern("ops.**.resolved", "ops.db.primary.resolved"),
    ).toBe(true);
    expect(matchTopicPattern("ops.**.resolved", "ops.db.opened")).toBe(false);
    expect(matchTopicPattern("**", "a")).toBe(true);
    expect(matchTopicPattern("**", "a.b.c.d")).toBe(true);
  });

  it("rejects malformed topics/patterns and avoids catastrophic backtracking on adversarial globstars", () => {
    expect(isValidTopicName("ops.incident.opened")).toBe(true);
    expect(isValidTopicName("ops.incident.*")).toBe(false);
    expect(isValidTopicName("ops..incident")).toBe(false);
    expect(isValidTopicName(" ops.incident")).toBe(false);
    expect(isValidTopicName("")).toBe(false);

    expect(isValidTopicPattern("ops.incident.*")).toBe(true);
    expect(isValidTopicPattern("ops.**.failed")).toBe(true);
    expect(isValidTopicPattern("ops.inc*dent")).toBe(false);
    expect(isValidTopicPattern("ops..failed")).toBe(false);

    // Adversarial multi-** pattern against long non-matching topic must finish in < 20ms
    const adversarialPattern = "**.a.**.a.**.a.**.a.**.a.**.b";
    const adversarialTopic = Array.from({ length: 30 }, () => "a").join(".");
    const start = performance.now();
    expect(matchTopicPattern(adversarialPattern, adversarialTopic)).toBe(false);
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(20);
  });

  it("evaluates safe dot-path JSON filter rules and blocks prototype pollution paths", () => {
    const payload = {
      severity: "p1",
      retries: 4,
      service: "billing-worker",
      tags: ["prod", "payments"],
      alerts: [{ labels: { region: "us-east-1" } }],
    };

    const res = evaluateTopicFilterRules(payload, [
      { path: "severity", op: "eq", value: "p1" },
      { path: "severity", op: "neq", value: "p3" },
      { path: "service", op: "prefix", value: "billing-" },
      { path: "tags", op: "contains", value: "payments" },
      {
        path: "alerts[0].labels.region",
        op: "in",
        value: ["us-east-1", "eu-west-1"],
      },
      { path: "retries", op: "gte", value: 3 },
      { path: "retries", op: "lt", value: 10 },
      { path: "alerts[0].labels.region", op: "exists" },
    ]);
    expect(res.matched).toBe(true);
    expect(res.results).toHaveLength(8);

    // Prototype-pollution attempts must return undefined & never match
    expect(
      getSafeTopicPathValue(payload, "__proto__.toString"),
    ).toBeUndefined();
    expect(
      getSafeTopicPathValue(payload, "constructor.prototype"),
    ).toBeUndefined();
    expect(
      getSafeTopicPathValue(payload, "alerts[0].__proto__.polluted"),
    ).toBeUndefined();

    const protoEval = evaluateTopicFilterRules(payload, [
      { path: "__proto__.toString", op: "exists" },
    ]);
    expect(protoEval.matched).toBe(false);
    expect(
      validateTopicFilterRules([{ path: "__proto__.x", op: "exists" }]),
    ).toContain("forbidden prototype");
    expect(
      validateTopicFilterRules([
        { path: "constructor.name", op: "eq", value: "Object" },
      ]),
    ).toContain("forbidden prototype");
  });

  it("renders prompts in a single pass with prototype-safe lookup and full secret scrubbing", () => {
    const payload = {
      service: "payments-api",
      tokenCount: 150,
      apiKey: "super-secret-inline-value",
      dbPassword: "my-plain-password",
      note: "Upstream failed with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c and key sk-live-abcdef1234567890abcdef1234",
      injected: "{{payload.service}}",
      alerts: [{ name: "HighErrorRate" }],
    };

    const rendered = renderTopicPromptPreview(
      "Topic={{topic}} svc={{payload.service}} alert={{payload.alerts[0].name}} count={{payload.tokenCount}} key={{payload.apiKey}} pw={{payload.dbPassword}} proto={{payload.__proto__.toString}} inj={{payload.injected}} note={{payload.note}}",
      "ops.incident.opened",
      payload,
    );

    expect(rendered).toContain("Topic=ops.incident.opened");
    expect(rendered).toContain("svc=payments-api");
    expect(rendered).toContain("alert=HighErrorRate");
    expect(rendered).toContain("count=150");
    // Sensitive key paths redacted
    expect(rendered).toContain("key=[REDACTED]");
    expect(rendered).toContain("pw=[REDACTED]");
    expect(rendered).not.toContain("super-secret-inline-value");
    expect(rendered).not.toContain("my-plain-password");
    // Embedded Bearer JWT & sk-live key redacted
    expect(rendered).not.toContain("eyJhbGciOiJIUzI1Ni");
    expect(rendered).not.toContain("sk-live-abcdef");
    // Prototype lookup empty
    expect(rendered).toContain("proto= ");
    // Single-pass: literal placeholder inside payload is NOT re-interpolated
    expect(rendered).toContain("inj={{payload.service}}");
  });

  it("enforces cascade depth limits and bounded 2,000-entry cooldown map", () => {
    expect(clampMaxCascadeDepth(undefined)).toBe(3);
    expect(clampMaxCascadeDepth(0)).toBe(1);
    expect(clampMaxCascadeDepth(99)).toBe(8);
    expect(checkCascadeDepthAllowed(0, 3)).toBe(true);
    expect(checkCascadeDepthAllowed(2, 3)).toBe(true);
    expect(checkCascadeDepthAllowed(3, 3)).toBe(false);

    const tracker = new BoundedTopicCooldownTracker(TOPIC_MAX_COOLDOWN_ENTRIES);
    const t0 = 1_700_000_000_000;

    // First live call allowed & recorded
    const first = evaluateCascadeAndCooldown(tracker, {
      subscriptionId: "sub-1",
      maxCascadeDepth: 3,
      cooldownSec: 60,
      cascadeDepth: 0,
      dedupKey: "inc-42",
      topic: "ops.incident.opened",
      dryRun: false,
      nowMs: t0,
    });
    expect(first.allowed).toBe(true);
    expect(first.reason).toBe("allowed");

    // Second live call within 60s blocked by cooldown
    const second = evaluateCascadeAndCooldown(tracker, {
      subscriptionId: "sub-1",
      maxCascadeDepth: 3,
      cooldownSec: 60,
      cascadeDepth: 0,
      dedupKey: "inc-42",
      topic: "ops.incident.opened",
      dryRun: false,
      nowMs: t0 + 30_000,
    });
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe("suppressed_cooldown");

    // After cooldown expires, allowed again
    const third = evaluateCascadeAndCooldown(tracker, {
      subscriptionId: "sub-1",
      maxCascadeDepth: 3,
      cooldownSec: 60,
      cascadeDepth: 0,
      dedupKey: "inc-42",
      topic: "ops.incident.opened",
      dryRun: false,
      nowMs: t0 + 61_000,
    });
    expect(third.allowed).toBe(true);

    // Cascade depth equal to maxCascadeDepth strictly blocked
    const cascadeBlocked = evaluateCascadeAndCooldown(tracker, {
      subscriptionId: "sub-1",
      maxCascadeDepth: 3,
      cooldownSec: 60,
      cascadeDepth: 3,
      dedupKey: "inc-99",
      topic: "ops.incident.opened",
      dryRun: false,
      nowMs: t0 + 62_000,
    });
    expect(cascadeBlocked.allowed).toBe(false);
    expect(cascadeBlocked.reason).toBe("suppressed_cascade_limit");

    // Memory bound check: inserting > 2,000 keys strictly caps Map at 2,000 entries
    tracker.clear();
    for (let i = 0; i < 2_150; i += 1) {
      tracker.record("sub-storm", `key-${i}`, 300, t0 + i);
    }
    expect(tracker.size).toBe(TOPIC_MAX_COOLDOWN_ENTRIES);
    // Oldest keys evicted, newest key retained
    expect(tracker.isInCooldown("sub-storm", "key-0", t0 + 2_200)).toBe(false);
    expect(tracker.isInCooldown("sub-storm", "key-2149", t0 + 2_200)).toBe(
      true,
    );
  });
});

describe("AgentTopicBusService — CRUD, Audit, Publish, Cooldown, Cascade & Simulate", () => {
  it("performs CRUD lifecycle and writes AuditService logs for create/update/delete", async () => {
    const { service, auditLogs } = createHarness();

    const created = await service.createSubscription(
      {
        name: "Incident P1 Triage",
        description: "Auto-triage P1 incidents",
        projectId: PROJECT_A_ID,
        topicPattern: "ops.incident.*",
        filterRules: [{ path: "severity", op: "eq", value: "p1" }],
        targetKind: "employee",
        targetId: TARGET_EMPLOYEE_ID,
        sessionStrategy: "reuse_or_steer",
        promptTemplate: "Triage {{topic}} for {{payload.service}}",
        maxCascadeDepth: 4,
        cooldownSec: 120,
        enabled: true,
      },
      ADMIN_USER,
    );

    expect(created.id).toBeTruthy();
    expect(created.createdBy).toBe(ADMIN_USER.id);
    expect(created.matchCount).toBe(0);
    expect(created.lastMatchedAt).toBeNull();
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      userId: ADMIN_USER.id,
      username: ADMIN_USER.username,
      action: "agent_topic_bus.create",
      resource: AGENT_TOPIC_BUS_AUDIT_RESOURCE,
      resourceId: created.id,
      result: "success",
    });

    const listRes = await service.listSubscriptions(
      {
        projectId: PROJECT_A_ID,
        enabled: true,
        targetKind: "employee",
        topicPattern: "ops.incident",
      },
      ADMIN_USER,
    );
    expect(listRes.total).toBe(1);
    expect(listRes.items[0].id).toBe(created.id);

    const updated = await service.updateSubscription(
      created.id,
      {
        name: "Incident P1/P2 Triage",
        cooldownSec: 45,
        filterRules: [{ path: "severity", op: "in", value: ["p1", "p2"] }],
      },
      ADMIN_USER,
    );
    expect(updated.name).toBe("Incident P1/P2 Triage");
    expect(updated.cooldownSec).toBe(45);
    expect(auditLogs).toHaveLength(2);
    expect(auditLogs[1].action).toBe("agent_topic_bus.update");

    const deleted = await service.deleteSubscription(created.id, ADMIN_USER);
    expect(deleted).toEqual({ deleted: true, id: created.id });
    expect(auditLogs).toHaveLength(3);
    expect(auditLogs[2].action).toBe("agent_topic_bus.delete");

    await expect(
      service.deleteSubscription(created.id, ADMIN_USER),
    ).rejects.toThrow(NotFoundException);
  });

  it("rejects invalid topic patterns, prototype paths, and out-of-range cascade limits", async () => {
    const { service } = createHarness();

    await expect(
      service.createSubscription(
        {
          name: "Bad pattern",
          topicPattern: "ops..bad*",
          targetKind: "employee",
          targetId: TARGET_EMPLOYEE_ID,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createSubscription(
        {
          name: "Proto filter",
          topicPattern: "ops.incident.*",
          filterRules: [{ path: "__proto__.polluted", op: "exists" }],
          targetKind: "sop",
          targetId: TARGET_SOP_ID,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createSubscription(
        {
          name: "Too deep cascade",
          topicPattern: "ops.incident.*",
          targetKind: "task",
          targetId: TARGET_TASK_ID,
          maxCascadeDepth: 9,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("evaluates dryRun without side effects, dispatches live publishes with stats & DomainEventBus emit, and blocks cascade/cooldown storms", async () => {
    const { service, store, emittedEvents } = createHarness();
    const t0 = 1_710_000_000_000;

    const p1Sub = await service.createSubscription(
      {
        name: "P1 Responder",
        topicPattern: "ops.incident.*",
        filterRules: [{ path: "severity", op: "eq", value: "p1" }],
        targetKind: "employee",
        targetId: TARGET_EMPLOYEE_ID,
        sessionStrategy: "reuse_or_steer",
        promptTemplate:
          "Investigate {{topic}} on {{payload.service}} key={{payload.apiKey}}",
        maxCascadeDepth: 3,
        cooldownSec: 60,
        enabled: true,
      },
      ADMIN_USER,
    );

    const p2Sub = await service.createSubscription(
      {
        name: "P2 Responder",
        topicPattern: "ops.incident.*",
        filterRules: [{ path: "severity", op: "eq", value: "p2" }],
        targetKind: "sop",
        targetId: TARGET_SOP_ID,
        enabled: true,
      },
      ADMIN_USER,
    );

    // Disabled subscription should be ignored by publish
    await service.createSubscription(
      {
        name: "Disabled Catchall",
        topicPattern: "ops.incident.*",
        targetKind: "task",
        targetId: TARGET_TASK_ID,
        enabled: false,
      },
      ADMIN_USER,
    );

    // 1. Dry-run publish: zero DB mutation, zero cooldown mutation, zero bus emit
    const dryRes = await service.publish(
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db", apiKey: "secret-abc" },
        dedupKey: "inc-100",
        cascadeDepth: 1,
        dryRun: true,
      },
      REGULAR_USER,
      t0,
    );

    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.matchedCount).toBe(1);
    expect(dryRes.dispatchedCount).toBe(0);
    expect(dryRes.suppressedCount).toBe(1);
    expect(dryRes.results).toHaveLength(2);
    expect(
      dryRes.results.find((r) => r.subscriptionId === p1Sub.id),
    ).toMatchObject({
      outcome: "matched",
      targetKind: "employee",
      targetId: TARGET_EMPLOYEE_ID,
    });
    expect(
      dryRes.results.find((r) => r.subscriptionId === p1Sub.id)
        ?.renderedPromptPreview,
    ).toBe("Investigate ops.incident.db.failover on orders-db key=[REDACTED]");
    expect(
      dryRes.results.find((r) => r.subscriptionId === p2Sub.id)?.outcome,
    ).toBe("suppressed_filter");
    expect(store.get(p1Sub.id)?.matchCount).toBe(0);
    expect(service.getCooldownTrackerSize()).toBe(0);
    expect(emittedEvents).toHaveLength(0);

    // 2. Live publish (ADMIN only): dispatches, increments matchCount & lastMatchedAt, emits scrubbed event on DomainEventBus
    const liveRes = await service.publish(
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db", apiKey: "secret-abc" },
        dedupKey: "inc-100",
        cascadeDepth: 1,
        dryRun: false,
      },
      ADMIN_USER,
      t0 + 1_000,
    );

    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.matchedCount).toBe(1);
    expect(liveRes.dispatchedCount).toBe(1);
    expect(liveRes.suppressedCount).toBe(1);
    expect(
      liveRes.results.find((r) => r.subscriptionId === p1Sub.id)?.outcome,
    ).toBe("dispatched");
    expect(store.get(p1Sub.id)?.matchCount).toBe(1);
    expect(store.get(p1Sub.id)?.lastMatchedAt?.getTime()).toBe(t0 + 1_000);
    expect(emittedEvents).toHaveLength(1);
    expect(emittedEvents[0]).toMatchObject({
      topic: "ops.incident.db.failover",
      subscriptionId: p1Sub.id,
      targetKind: "employee",
      targetId: TARGET_EMPLOYEE_ID,
      cascadeDepth: 1,
      nextCascadeDepth: 2,
      dedupKey: "inc-100",
      publishedBy: ADMIN_USER.id,
      renderedPromptPreview:
        "Investigate ops.incident.db.failover on orders-db key=[REDACTED]",
    });

    // 3. Duplicate live publish within cooldown window is suppressed
    const cooldownRes = await service.publish(
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db" },
        dedupKey: "inc-100",
        cascadeDepth: 1,
      },
      ADMIN_USER,
      t0 + 10_000,
    );
    expect(cooldownRes.dispatchedCount).toBe(0);
    expect(cooldownRes.matchedCount).toBe(0);
    expect(cooldownRes.suppressedCount).toBe(2);
    expect(
      cooldownRes.results.find((r) => r.subscriptionId === p1Sub.id)?.outcome,
    ).toBe("suppressed_cooldown");
    expect(store.get(p1Sub.id)?.matchCount).toBe(1);
    expect(emittedEvents).toHaveLength(1);

    // 4. Cascade depth >= maxCascadeDepth is strictly blocked even with fresh dedupKey
    const cascadeRes = await service.publish(
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db" },
        dedupKey: "inc-101",
        cascadeDepth: 3,
      },
      ADMIN_USER,
      t0 + 11_000,
    );
    expect(cascadeRes.dispatchedCount).toBe(0);
    expect(
      cascadeRes.results.find((r) => r.subscriptionId === p1Sub.id)?.outcome,
    ).toBe("suppressed_cascade");

    // 5. Distinct dedupKey below maxCascadeDepth dispatches cleanly
    const distinctRes = await service.publish(
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db" },
        dedupKey: "inc-102",
        cascadeDepth: 2,
      },
      ADMIN_USER,
      t0 + 12_000,
    );
    expect(distinctRes.dispatchedCount).toBe(1);
    expect(store.get(p1Sub.id)?.matchCount).toBe(2);
    expect(emittedEvents).toHaveLength(2);
    expect(emittedEvents[1].nextCascadeDepth).toBe(3);

    // 6. Single-subscription simulate inspects cooldown/cascade/filter without mutating state
    const simCooldown = await service.simulateSubscription(
      p1Sub.id,
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db", apiKey: "leaked-key" },
        dedupKey: "inc-100",
        cascadeDepth: 0,
      },
      REGULAR_USER,
      t0 + 20_000,
    );
    expect(simCooldown.topicMatched).toBe(true);
    expect(simCooldown.filterMatched).toBe(true);
    expect(simCooldown.cooldownActive).toBe(true);
    expect(simCooldown.wouldDispatch).toBe(false);
    expect(simCooldown.outcome).toBe("suppressed_cooldown");
    expect(simCooldown.renderedPromptPreview).toContain("[REDACTED]");
    expect(simCooldown.renderedPromptPreview).not.toContain("leaked-key");

    const simFresh = await service.simulateSubscription(
      p1Sub.id,
      {
        topic: "ops.incident.db.failover",
        payload: { severity: "p1", service: "orders-db" },
        dedupKey: "inc-fresh",
        cascadeDepth: 0,
      },
      REGULAR_USER,
      t0 + 20_000,
    );
    expect(simFresh.wouldDispatch).toBe(true);
    expect(simFresh.outcome).toBe("matched");
    // Simulate never mutates matchCount or emits events
    expect(store.get(p1Sub.id)?.matchCount).toBe(2);
    expect(emittedEvents).toHaveLength(2);
  });

  it("scopes publish by projectId when provided (global + matching project only) and isolates global publish from project-scoped subscriptions", async () => {
    const { service, emittedEvents } = createHarness({
      memberProjectsByUser: {
        [REGULAR_USER.id]: [PROJECT_A_ID],
      },
    });

    const globalSub = await service.createSubscription(
      {
        name: "Global Deploy Watcher",
        topicPattern: "deployment.*",
        targetKind: "employee",
        targetId: TARGET_EMPLOYEE_ID,
        promptTemplate: "Global deploy {{payload.version}}",
      },
      ADMIN_USER,
    );
    const projASub = await service.createSubscription(
      {
        name: "Project A Deploy Watcher",
        projectId: PROJECT_A_ID,
        topicPattern: "deployment.*",
        targetKind: "sop",
        targetId: TARGET_SOP_ID,
        promptTemplate: "Project A prompt {{payload.version}}",
      },
      ADMIN_USER,
    );
    const projBSub = await service.createSubscription(
      {
        name: "Project B Deploy Watcher",
        projectId: PROJECT_B_ID,
        topicPattern: "deployment.*",
        targetKind: "task",
        targetId: TARGET_TASK_ID,
        promptTemplate: "SECRET PROJECT B TEMPLATE {{payload.version}}",
      },
      ADMIN_USER,
    );

    // (a) Global publish with projectId: undefined MUST skip non-null project_id subscriptions
    const globalLiveRes = await service.publish(
      {
        topic: "deployment.completed",
        payload: { version: "2.1.0" },
        dryRun: false,
      },
      ADMIN_USER,
    );
    expect(globalLiveRes.matchedCount).toBe(1);
    expect(globalLiveRes.dispatchedCount).toBe(1);
    expect(globalLiveRes.results.map((r) => r.subscriptionId)).toEqual([
      globalSub.id,
    ]);
    expect(emittedEvents.map((e) => e.subscriptionId)).toEqual([globalSub.id]);

    // (b) Project-scoped dry-run by member USER (fresh dedupKey) includes global + member project A only
    const res = await service.publish(
      {
        topic: "deployment.completed",
        payload: { version: "2.1.0" },
        projectId: PROJECT_A_ID,
        dedupKey: "deploy-proj-a-2.1.0",
        dryRun: true,
      },
      REGULAR_USER,
    );

    expect(res.matchedCount).toBe(2);
    const matchedIds = res.results.map((r) => r.subscriptionId).sort();
    expect(matchedIds).toEqual([globalSub.id, projASub.id].sort());
    expect(matchedIds).not.toContain(projBSub.id);
    expect(JSON.stringify(res)).not.toContain("SECRET PROJECT B TEMPLATE");
  });

  it("blocks non-ADMIN from live publish (403) and enforces project_members isolation on list, dry-run publish, and simulate", async () => {
    const { service, store, emittedEvents } = createHarness({
      memberProjectsByUser: {
        [REGULAR_USER.id]: [PROJECT_A_ID],
      },
    });

    const globalSub = await service.createSubscription(
      {
        name: "Global Sub",
        topicPattern: "ops.*",
        targetKind: "employee",
        targetId: TARGET_EMPLOYEE_ID,
        promptTemplate: "Global template",
      },
      ADMIN_USER,
    );
    const projASub = await service.createSubscription(
      {
        name: "Project A Sub",
        projectId: PROJECT_A_ID,
        topicPattern: "ops.*",
        targetKind: "sop",
        targetId: TARGET_SOP_ID,
        promptTemplate: "Project A template",
      },
      ADMIN_USER,
    );
    const projBSub = await service.createSubscription(
      {
        name: "Project B Confidential Sub",
        projectId: PROJECT_B_ID,
        topicPattern: "ops.*",
        targetKind: "task",
        targetId: TARGET_TASK_ID,
        promptTemplate: "TOP SECRET PROJECT B PROMPT",
      },
      ADMIN_USER,
    );

    // 1. Non-ADMIN live publish (dryRun: false or omitted) -> 403 ForbiddenException
    await expect(
      service.publish(
        { topic: "ops.alert", payload: {}, dryRun: false },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.publish({ topic: "ops.alert", payload: {} }, REGULAR_USER),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.publish(
        {
          topic: "ops.alert",
          payload: {},
          projectId: PROJECT_A_ID,
          dryRun: false,
        },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(emittedEvents).toHaveLength(0);
    expect(store.get(globalSub.id)?.matchCount).toBe(0);

    // 2. Non-ADMIN dry-run publish targeting an inaccessible project -> 403 ForbiddenException
    await expect(
      service.publish(
        {
          topic: "ops.alert",
          payload: {},
          projectId: PROJECT_B_ID,
          dryRun: true,
        },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 3. Non-ADMIN global dry-run never leaks Project A or Project B prompt templates
    const globalDryRun = await service.publish(
      { topic: "ops.alert", payload: {}, dryRun: true },
      REGULAR_USER,
    );
    expect(globalDryRun.results.map((r) => r.subscriptionId)).toEqual([
      globalSub.id,
    ]);
    expect(JSON.stringify(globalDryRun)).not.toContain(
      "TOP SECRET PROJECT B PROMPT",
    );

    // 4. Non-ADMIN listSubscriptions returns only global + member project A; explicit Project B query -> 403
    const userList = await service.listSubscriptions({}, REGULAR_USER);
    expect(userList.items.map((i) => i.id).sort()).toEqual(
      [globalSub.id, projASub.id].sort(),
    );
    expect(userList.items.some((i) => i.id === projBSub.id)).toBe(false);

    await expect(
      service.listSubscriptions({ projectId: PROJECT_B_ID }, REGULAR_USER),
    ).rejects.toThrow(ForbiddenException);

    // 5. Non-ADMIN simulateSubscription succeeds on global & Project A, but fails closed (403) on Project B
    const simA = await service.simulateSubscription(
      projASub.id,
      { topic: "ops.alert", payload: {} },
      REGULAR_USER,
    );
    expect(simA.wouldDispatch).toBe(true);

    await expect(
      service.simulateSubscription(
        projBSub.id,
        { topic: "ops.alert", payload: {} },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 6. Fail-closed when DataSource is omitted: non-ADMIN cannot access any project-scoped subscription
    const noDs = createHarness({ omitDataSource: true });
    const projOnly = await noDs.service.createSubscription(
      {
        name: "Project A Sub NoDS",
        projectId: PROJECT_A_ID,
        topicPattern: "ops.*",
        targetKind: "sop",
        targetId: TARGET_SOP_ID,
      },
      ADMIN_USER,
    );
    await expect(
      noDs.service.simulateSubscription(
        projOnly.id,
        { topic: "ops.alert", payload: {} },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe("AgentTopicBusController — Route Ordering & AuthZ Guard Metadata", () => {
  it("declares JwtAuthGuard, explicit @Roles on every handler, zero @WriteGuard, and static routes before :id", () => {
    const basePath = Reflect.getMetadata(
      PATH_METADATA,
      AgentTopicBusController,
    );
    expect(basePath).toBe("agent-topic-bus");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      AgentTopicBusController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = AgentTopicBusController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof AgentTopicBusController] === "function",
    );

    const routes: Array<{ name: string; path: string; roles: UserRole[] }> = [];
    for (const name of methodNames) {
      const handler = proto[name as keyof AgentTopicBusController] as object;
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

    expect(routes).toHaveLength(6);

    // Static routes must precede all :id parameterized routes
    const firstParamIndex = routes.findIndex((r) => r.path.includes(":id"));
    expect(firstParamIndex).toBeGreaterThan(0);
    const staticAfterParam = routes
      .slice(firstParamIndex)
      .filter((r) => !r.path.includes(":id"));
    expect(staticAfterParam).toEqual([]);

    // Verify exact role gates per endpoint
    const byName = new Map(routes.map((r) => [r.name, r.roles]));
    expect(byName.get("listSubscriptions")).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("publish")).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(byName.get("simulateSubscription")).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(byName.get("createSubscription")).toEqual([UserRole.ADMIN]);
    expect(byName.get("updateSubscription")).toEqual([UserRole.ADMIN]);
    expect(byName.get("deleteSubscription")).toEqual([UserRole.ADMIN]);
  });
});
