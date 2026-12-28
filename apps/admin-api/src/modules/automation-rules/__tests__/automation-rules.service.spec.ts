// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 999 > 900、createHarness@L103 函数体 352 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
import { AddAutomationRules1790000000452 } from "../../../migrations/1790000000452-AddAutomationRules";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { AutomationRulesController } from "../automation-rules.controller";
import {
  AUTOMATION_RULE_FIRED_EVENT,
  AUTOMATION_RULES_AUDIT_RESOURCE,
  AutomationRulesService,
  type AutomationRuleFiredEventPayload,
} from "../automation-rules.service";
import {
  AUTOMATION_MAX_CONDITIONS,
  computeDedupFingerprint,
  evaluateAlertStormSuppression,
  evaluateAllConditions,
  evaluateRuleAgainstEvent,
  lookupSafeField,
  matchGlobPattern,
  parseSafeFieldPath,
  renderDedupKey,
  validateActionConfig,
  validateConditions,
  validateDedupKeyTemplate,
} from "../automation-rules.util";
import {
  AutomationEventRule,
  type AutomationCondition,
} from "../entities/automation-event-rule.entity";
import { AutomationRuleEvaluation } from "../entities/automation-rule-evaluation.entity";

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

const PROJECT_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOP_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";

function cloneRule(row: AutomationEventRule): AutomationEventRule {
  return {
    ...row,
    conditionsJson: Array.isArray(row.conditionsJson)
      ? row.conditionsJson.map((c) => ({
          ...c,
          value: Array.isArray(c.value) ? [...c.value] : c.value,
        }))
      : [],
    actionConfigJson: row.actionConfigJson ? { ...row.actionConfigJson } : {},
    lastFiredAt: row.lastFiredAt ? new Date(row.lastFiredAt.getTime()) : null,
    createdAt: new Date(row.createdAt.getTime()),
    updatedAt: new Date(row.updatedAt.getTime()),
  };
}

function cloneEval(row: AutomationRuleEvaluation): AutomationRuleEvaluation {
  return {
    ...row,
    createdAt: new Date(row.createdAt.getTime()),
  };
}

function createHarness(options?: {
  memberProjectsByUser?: Record<number, string[]>;
  omitDataSource?: boolean;
}) {
  const ruleStore = new Map<string, AutomationEventRule>();
  const evalStore = new Map<string, AutomationRuleEvaluation>();
  const auditLogs: AuditLogPayload[] = [];
  const eventBus = new DomainEventBus();
  const firedEvents: AutomationRuleFiredEventPayload[] = [];
  const memberProjectsByUser = options?.memberProjectsByUser ?? {};
  let saveCalls = 0;
  let evalSaveCalls = 0;
  let updateCalls = 0;
  let deleteCalls = 0;

  eventBus.on<AutomationRuleFiredEventPayload>(
    AUTOMATION_RULE_FIRED_EVENT as unknown as DomainEventName,
    (payload) => {
      firedEvents.push(payload);
    },
  );

  let clockSeq = 0;
  const nextDate = () => new Date(Date.now() + ++clockSeq);

  const ruleRepo = {
    create(partial: Partial<AutomationEventRule>): AutomationEventRule {
      const now = nextDate();
      return {
        id: partial.id ?? randomUUID(),
        name: partial.name ?? "",
        description: partial.description ?? null,
        projectId: partial.projectId ?? null,
        enabled: partial.enabled ?? false,
        eventSource: partial.eventSource ?? "task_failed",
        eventPattern: partial.eventPattern ?? "*",
        conditionsJson: partial.conditionsJson ?? [],
        actionKind: partial.actionKind ?? "open_war_room",
        actionConfigJson: partial.actionConfigJson ?? {},
        dedupKeyTemplate: partial.dedupKeyTemplate ?? null,
        cooldownSeconds: partial.cooldownSeconds ?? 300,
        maxFiresPerHour: partial.maxFiresPerHour ?? 12,
        firesLastHour: partial.firesLastHour ?? 0,
        suppressedCount: partial.suppressedCount ?? 0,
        lastFiredAt: partial.lastFiredAt ?? null,
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },

    async save(entity: AutomationEventRule): Promise<AutomationEventRule> {
      saveCalls += 1;
      const now = nextDate();
      const stored = cloneRule({
        ...entity,
        id: entity.id || randomUUID(),
        createdAt: entity.createdAt ?? now,
        updatedAt: now,
      });
      ruleStore.set(stored.id, stored);
      return cloneRule(stored);
    },

    async findOne(opts: {
      where?: { id?: string };
    }): Promise<AutomationEventRule | null> {
      const id = opts?.where?.id;
      if (!id) return null;
      const found = ruleStore.get(id);
      return found ? cloneRule(found) : null;
    },

    async delete(criteria: { id: string }): Promise<{ affected: number }> {
      deleteCalls += 1;
      const existed = ruleStore.delete(criteria.id);
      if (existed) {
        // Mirror DB FK ON DELETE CASCADE on automation_rule_evaluations.rule_id
        for (const [evalId, ev] of evalStore.entries()) {
          if (ev.ruleId === criteria.id) {
            evalStore.delete(evalId);
          }
        }
      }
      return { affected: existed ? 1 : 0 };
    },

    createQueryBuilder(_alias?: string) {
      type Clause = { sql: string; params: Record<string, unknown> };
      const clauses: Clause[] = [];
      let takeVal: number | undefined;
      let skipVal = 0;
      let isUpdate = false;
      let updatePatch: Record<string, unknown> = {};

      const applyClauses = (rows: AutomationEventRule[]) =>
        rows.filter((row) =>
          clauses.every(({ sql, params }) => {
            if (sql === "rule.project_id = :projectId") {
              return row.projectId === params.projectId;
            }
            if (sql === "rule.project_id IS NULL") {
              return row.projectId === null;
            }
            if (
              sql ===
              "(rule.project_id IS NULL OR rule.project_id = :projectId)"
            ) {
              return (
                row.projectId === null || row.projectId === params.projectId
              );
            }
            if (
              sql ===
              "(rule.project_id IS NULL OR rule.project_id IN (:...memberProjectIds) OR rule.created_by = :actorId)"
            ) {
              const ids = params.memberProjectIds as string[];
              return (
                row.projectId === null ||
                ids.includes(row.projectId) ||
                row.createdBy === params.actorId
              );
            }
            if (
              sql === "(rule.project_id IS NULL OR rule.created_by = :actorId)"
            ) {
              return row.projectId === null || row.createdBy === params.actorId;
            }
            if (sql === "rule.event_source = :eventSource") {
              return row.eventSource === params.eventSource;
            }
            if (sql === "rule.action_kind = :actionKind") {
              return row.actionKind === params.actionKind;
            }
            if (sql === "rule.enabled = :enabled") {
              return row.enabled === params.enabled;
            }
            if (sql.includes("ILIKE :search")) {
              const needle = String(params.search ?? "")
                .replace(/^%|%$/g, "")
                .replace(/\\([%_\\])/g, "$1")
                .toLowerCase();
              return (
                row.name.toLowerCase().includes(needle) ||
                row.eventPattern.toLowerCase().includes(needle)
              );
            }
            if (sql === "id = :id") {
              return row.id === params.id;
            }
            return true;
          }),
        );

      const qb = {
        where(sql: string, params: Record<string, unknown> = {}) {
          clauses.push({ sql, params });
          return qb;
        },
        andWhere(sql: string, params: Record<string, unknown> = {}) {
          clauses.push({ sql, params });
          return qb;
        },
        orderBy(_col: string, _dir?: "ASC" | "DESC") {
          return qb;
        },
        addOrderBy(_col: string, _dir?: "ASC" | "DESC") {
          return qb;
        },
        take(n: number) {
          takeVal = n;
          return qb;
        },
        skip(n: number) {
          skipVal = n;
          return qb;
        },
        update(_entity: unknown) {
          isUpdate = true;
          return qb;
        },
        set(patch: Record<string, unknown>) {
          updatePatch = patch;
          return qb;
        },
        async execute() {
          if (!isUpdate) return { affected: 0 };
          updateCalls += 1;
          const matched = applyClauses(Array.from(ruleStore.values()));
          for (const row of matched) {
            if (typeof updatePatch.firesLastHour === "number") {
              row.firesLastHour = updatePatch.firesLastHour;
            }
            if (typeof updatePatch.suppressedCount === "function") {
              row.suppressedCount = (row.suppressedCount ?? 0) + 1;
            } else if (typeof updatePatch.suppressedCount === "number") {
              row.suppressedCount = updatePatch.suppressedCount;
            }
            if (updatePatch.lastFiredAt instanceof Date) {
              row.lastFiredAt = updatePatch.lastFiredAt;
            }
            if (updatePatch.updatedAt instanceof Date) {
              row.updatedAt = updatePatch.updatedAt;
            }
            ruleStore.set(row.id, cloneRule(row));
          }
          return { affected: matched.length };
        },
        async getMany(): Promise<AutomationEventRule[]> {
          const filtered = applyClauses(Array.from(ruleStore.values())).sort(
            (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
          );
          const sliced =
            takeVal !== undefined
              ? filtered.slice(skipVal, skipVal + takeVal)
              : filtered.slice(skipVal);
          return sliced.map(cloneRule);
        },
        async getManyAndCount(): Promise<[AutomationEventRule[], number]> {
          const filtered = applyClauses(Array.from(ruleStore.values())).sort(
            (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
          );
          const sliced =
            takeVal !== undefined
              ? filtered.slice(skipVal, skipVal + takeVal)
              : filtered.slice(skipVal);
          return [sliced.map(cloneRule), filtered.length];
        },
      };
      return qb;
    },
  } as unknown as Repository<AutomationEventRule>;

  const evalRepo = {
    create(
      partial: Partial<AutomationRuleEvaluation>,
    ): AutomationRuleEvaluation {
      return {
        id: partial.id ?? randomUUID(),
        ruleId: partial.ruleId ?? "",
        eventSource: partial.eventSource ?? "task_failed",
        eventKey: partial.eventKey ?? "",
        dedupFingerprint: partial.dedupFingerprint ?? "",
        outcome: partial.outcome ?? "not_matched",
        reason: partial.reason ?? null,
        createdAt: partial.createdAt ?? nextDate(),
      };
    },

    async save(
      entity: AutomationRuleEvaluation,
    ): Promise<AutomationRuleEvaluation> {
      evalSaveCalls += 1;
      const stored = cloneEval({
        ...entity,
        id: entity.id || randomUUID(),
        createdAt: entity.createdAt ?? nextDate(),
      });
      evalStore.set(stored.id, stored);
      return cloneEval(stored);
    },

    createQueryBuilder(_alias?: string) {
      type Clause = { sql: string; params: Record<string, unknown> };
      const clauses: Clause[] = [];
      let takeVal: number | undefined;

      const qb = {
        where(sql: string, params: Record<string, unknown> = {}) {
          clauses.push({ sql, params });
          return qb;
        },
        andWhere(sql: string, params: Record<string, unknown> = {}) {
          clauses.push({ sql, params });
          return qb;
        },
        orderBy(_col: string, _dir?: "ASC" | "DESC") {
          return qb;
        },
        take(n: number) {
          takeVal = n;
          return qb;
        },
        async getMany(): Promise<AutomationRuleEvaluation[]> {
          const filtered = Array.from(evalStore.values())
            .filter((row) =>
              clauses.every(({ sql, params }) => {
                if (sql === "ev.rule_id = :ruleId") {
                  return row.ruleId === params.ruleId;
                }
                if (sql === "ev.rule_id IN (:...ruleIds)") {
                  return (params.ruleIds as string[]).includes(row.ruleId);
                }
                if (sql === "ev.outcome = :outcome") {
                  return row.outcome === params.outcome;
                }
                if (sql === "ev.created_at >= :cutoff") {
                  return (
                    row.createdAt.getTime() >= (params.cutoff as Date).getTime()
                  );
                }
                return true;
              }),
            )
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          const sliced =
            takeVal !== undefined ? filtered.slice(0, takeVal) : filtered;
          return sliced.map(cloneEval);
        },
      };
      return qb;
    },
  } as unknown as Repository<AutomationRuleEvaluation>;

  const audit = {
    async log(payload: AuditLogPayload) {
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const dataSource = options?.omitDataSource
    ? null
    : ({
        async query(sql: string, params: unknown[] = []) {
          if (sql.includes("project_members")) {
            const userId = Number(params[0]);
            const projectIds = memberProjectsByUser[userId] ?? [];
            return projectIds.map((projectId) => ({ projectId }));
          }
          return [];
        },
      } as unknown as DataSource);

  const service = new AutomationRulesService(
    ruleRepo,
    evalRepo,
    audit,
    eventBus,
    dataSource,
  );

  return {
    service,
    ruleStore,
    evalStore,
    auditLogs,
    firedEvents,
    getWriteCounts: () => ({
      saveCalls,
      evalSaveCalls,
      updateCalls,
      deleteCalls,
    }),
  };
}

// ─── 1. Migration & Entity Invariants ────────────────────────────────────────

describe("AddAutomationRules1790000000452 migration & entity invariants", () => {
  it("executes symmetric idempotent up() and down() DDL with integer created_by and ON DELETE CASCADE", async () => {
    const upSql: string[] = [];
    const downSql: string[] = [];

    const migration = new AddAutomationRules1790000000452();
    expect(migration.name).toBe("AddAutomationRules1790000000452");

    await migration.up({
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as unknown as QueryRunner);

    await migration.down({
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as unknown as QueryRunner);

    const joinedUp = upSql.join("\n");
    const joinedDown = downSql.join("\n");

    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "automation_event_rules"',
    );
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "automation_rule_evaluations"',
    );
    expect(joinedUp).toContain('"created_by" integer NULL');
    expect(joinedUp).toContain("ON DELETE CASCADE");
    expect(joinedUp).not.toContain("CONCURRENTLY");
    expect(joinedDown).not.toContain("CONCURRENTLY");

    expect(joinedDown).toContain(
      'DROP TABLE IF EXISTS "automation_rule_evaluations"',
    );
    expect(joinedDown).toContain(
      'DROP TABLE IF EXISTS "automation_event_rules"',
    );

    // Every index created in up() has a symmetric DROP INDEX IF EXISTS in down()
    const createdIndexes = [
      ...joinedUp.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/g,
      ),
    ].map((m) => m[1]);
    expect(createdIndexes.length).toBeGreaterThanOrEqual(6);
    for (const idxName of createdIndexes) {
      expect(joinedDown).toContain(`DROP INDEX IF EXISTS "${idxName}"`);
    }
  });

  it("declares ZERO @Index or @Unique decorators on AutomationEventRule and AutomationRuleEvaluation entities", () => {
    const storage = getMetadataArgsStorage();
    const entityTargets = new Set<unknown>([
      AutomationEventRule,
      AutomationRuleEvaluation,
    ]);

    const entityIndexes = storage.indices.filter((i) =>
      entityTargets.has(i.target),
    );
    const entityUniques = storage.uniques.filter((u) =>
      entityTargets.has(u.target),
    );

    expect(entityIndexes).toHaveLength(0);
    expect(entityUniques).toHaveLength(0);
  });
});

// ─── 2. Controller Authz & Static-Before-:id Route Ordering ──────────────────

describe("AutomationRulesController metadata & route order", () => {
  it("guards class with JwtAuthGuard, puts @Roles on every handler, never mixes @WriteGuard, and declares static routes before :id", () => {
    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      AutomationRulesController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = AutomationRulesController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );

    const routes: Array<{ name: string; path: string; method: number }> = [];
    for (const name of methodNames) {
      const fn = (proto as unknown as Record<string, object>)[name];
      const routePath = Reflect.getMetadata(PATH_METADATA, fn);
      const reqMethod = Reflect.getMetadata(METHOD_METADATA, fn);
      if (routePath === undefined || reqMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, fn);
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, fn);
      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      expect(writeGuard).toBeUndefined();

      routes.push({ name, path: String(routePath), method: Number(reqMethod) });
    }

    expect(routes.length).toBe(6);

    const simulateIdx = routes.findIndex((r) => r.path === "simulate");
    const firstParamIdx = routes.findIndex((r) => r.path.includes(":id"));
    expect(simulateIdx).toBeGreaterThanOrEqual(0);
    expect(firstParamIdx).toBeGreaterThan(simulateIdx);
  });
});

// ─── 3. Pure Glob Matcher, Prototype-Safe AST Evaluator & Storm Suppressor ───

describe("automation-rules.util pure matcher & alert-storm suppressor", () => {
  it("matches glob patterns iteratively without ReDoS backtracking", () => {
    expect(matchGlobPattern("prod.deploy.*", "prod.deploy.checkout")).toBe(
      true,
    );
    expect(matchGlobPattern("prod.deploy.*", "prod.deploy.api.v2")).toBe(true);
    expect(matchGlobPattern("prod.deploy.*", "staging.deploy.api")).toBe(false);
    expect(matchGlobPattern("prod.*.failed", "prod.billing.failed")).toBe(true);
    expect(matchGlobPattern("task_?", "task_1")).toBe(true);
    expect(matchGlobPattern("task_?", "task_12")).toBe(false);
    expect(matchGlobPattern("*", "anything.goes")).toBe(true);

    // Pathological ReDoS-like wildcard input must complete almost instantaneously
    const evilPattern = `${"a*".repeat(40)}b`;
    const evilInput = `${"a".repeat(120)}c`;
    const t0 = Date.now();
    expect(matchGlobPattern(evilPattern, evilInput)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(50);
  });

  it("blocks prototype pollution paths and enforces max depth 6", () => {
    expect(parseSafeFieldPath("__proto__.polluted")).toBeNull();
    expect(parseSafeFieldPath("a.constructor.prototype")).toBeNull();
    expect(parseSafeFieldPath("meta.toString")).toBeNull();
    expect(parseSafeFieldPath("a.b.c.d.e.f")).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    expect(parseSafeFieldPath("a.b.c.d.e.f.g")).toBeNull();

    const payload = { nested: { items: [{ severity: "critical" }] } };
    expect(lookupSafeField(payload, "nested.items.0.severity")).toEqual({
      found: true,
      value: "critical",
    });
    expect(lookupSafeField(payload, "__proto__")).toEqual({
      found: false,
      value: undefined,
    });
  });

  it("evaluates all 9 operators with full per-condition trace and scrubs secrets", () => {
    const payload = {
      severity: "critical",
      env: "prod",
      message: "OOMKilled in checkout-worker",
      service: "checkout-api",
      retries: 5,
      latencyMs: 1200,
      tags: ["tier1", "payments"],
      apiKey: "sk-proj-secretvalue1234567890abcdef",
    };

    const conditions: AutomationCondition[] = [
      { field: "severity", op: "eq", value: "critical" },
      { field: "env", op: "neq", value: "dev" },
      { field: "message", op: "contains", value: "OOMKilled" },
      { field: "tags", op: "contains", value: "payments" },
      { field: "service", op: "starts_with", value: "checkout-" },
      { field: "retries", op: "gt", value: 3 },
      { field: "retries", op: "gte", value: 5 },
      { field: "latencyMs", op: "lt", value: 2000 },
      { field: "latencyMs", op: "lte", value: 1200 },
      { field: "env", op: "in", value: ["prod", "staging"] },
      { field: "apiKey", op: "starts_with", value: "sk-" },
    ];

    const res = evaluateAllConditions(payload, conditions);
    expect(res.passed).toBe(true);
    expect(res.traces).toHaveLength(conditions.length);

    // Sensitive key value must NEVER appear raw in condition trace
    const secretTrace = res.traces.find((t) => t.field === "apiKey");
    expect(secretTrace?.passed).toBe(true);
    expect(secretTrace?.actual).toBe("[REDACTED]");
    expect(secretTrace?.expected).toBe("[REDACTED]");
  });

  it("rejects more than 12 conditions and invalid action configs", () => {
    const tooMany: AutomationCondition[] = Array.from(
      { length: AUTOMATION_MAX_CONDITIONS + 1 },
      (_, idx) => ({ field: `f${idx}`, op: "eq", value: "x" }),
    );
    expect(validateConditions(tooMany)).toContain("exceeds maximum count");

    expect(validateActionConfig("trigger_sop", { sopId: SOP_ID })).toBeNull();
    expect(validateActionConfig("trigger_sop", {})).toContain("sopId");
    expect(
      validateActionConfig("wake_employee", { employeeId: EMPLOYEE_ID }),
    ).toBeNull();
    expect(
      validateActionConfig("emit_topic", { topic: "ops.incident.alert" }),
    ).toBeNull();
    expect(validateActionConfig("emit_topic", { topic: "" })).toContain(
      "topic",
    );
    expect(
      validateActionConfig("open_war_room", { severity: "sev1" }),
    ).toBeNull();
    expect(
      validateActionConfig("send_briefing", {
        channel: "inbox",
        recipientUserIds: [42],
      }),
    ).toBeNull();
    expect(
      validateActionConfig("open_war_room", {
        titleTemplate: "ok",
        constructor: { evil: true },
      }),
    ).toContain("forbidden key");
  });

  it("renders dedup keys safely and suppresses storms via dedup, cooldown, and sliding hourly cap", () => {
    const ruleId = "33333333-3333-4333-8333-333333333333";
    expect(validateDedupKeyTemplate("{{payload.__proto__}}")).toContain(
      "forbidden segment",
    );

    const rendered = renderDedupKey(
      "{{eventKey}}:{{payload.service}}:{{payload.apiKey}}",
      {
        eventSource: "task_failed",
        eventKey: "prod.deploy.api",
        payload: {
          service: "billing",
          apiKey: "sk-1234567890abcdef1234567890",
        },
      },
    );
    expect(rendered).toBe("prod.deploy.api:billing:[REDACTED]");

    const fp = computeDedupFingerprint(ruleId, rendered);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);

    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);

    // 1. Dedup suppression (raw key or fingerprint)
    const dedupRes = evaluateAlertStormSuppression({
      ruleId,
      cooldownSeconds: 300,
      maxFiresPerHour: 12,
      dedupKeyTemplate: "{{eventKey}}:{{payload.service}}",
      eventSource: "task_failed",
      eventKey: "prod.deploy.api",
      payload: { service: "billing" },
      recentDedupKeys: ["prod.deploy.api:billing"],
      nowMs,
    });
    expect(dedupRes.outcome).toBe("suppressed_dedup");
    expect(dedupRes.suppression.dedupHit).toBe(true);

    // 2. Cooldown suppression
    const cooldownRes = evaluateAlertStormSuppression({
      ruleId,
      cooldownSeconds: 300,
      maxFiresPerHour: 12,
      dedupKeyTemplate: "{{eventKey}}",
      eventSource: "task_failed",
      eventKey: "prod.deploy.api",
      payload: {},
      recentFireTimestamps: [nowMs - 45_000],
      nowMs,
    });
    expect(cooldownRes.outcome).toBe("suppressed_cooldown");
    expect(cooldownRes.suppression.cooldownActive).toBe(true);
    expect(cooldownRes.suppression.cooldownRemainingSeconds).toBe(255);

    // 3. Sliding hourly cap suppression (cooldown passed, 3 fires within last hour, 1 older fire > 1h ignored)
    const rateCapRes = evaluateAlertStormSuppression({
      ruleId,
      cooldownSeconds: 60,
      maxFiresPerHour: 3,
      dedupKeyTemplate: "{{eventKey}}",
      eventSource: "task_failed",
      eventKey: "prod.deploy.api",
      payload: {},
      recentFireTimestamps: [
        nowMs - 4_000_000, // > 1 hour ago (ignored)
        nowMs - 2_400_000,
        nowMs - 1_200_000,
        nowMs - 120_000, // past 60s cooldown
      ],
      nowMs,
    });
    expect(rateCapRes.outcome).toBe("suppressed_rate_cap");
    expect(rateCapRes.suppression.rateCapHit).toBe(true);
    expect(rateCapRes.suppression.firesInLastHour).toBe(3);

    // 4. Clean fire
    const passRes = evaluateAlertStormSuppression({
      ruleId,
      cooldownSeconds: 60,
      maxFiresPerHour: 3,
      dedupKeyTemplate: "{{eventKey}}",
      eventSource: "task_failed",
      eventKey: "prod.deploy.api",
      payload: {},
      recentFireTimestamps: [nowMs - 120_000],
      nowMs,
    });
    expect(passRes.outcome).toBe("matched_fired");
  });

  it("produces complete non-short-circuited trace when a rule fails conditions", () => {
    const res = evaluateRuleAgainstEvent(
      {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Prod Critical Rule",
        enabled: true,
        eventSource: "task_failed",
        eventPattern: "prod.deploy.*",
        conditionsJson: [
          { field: "severity", op: "eq", value: "critical" },
          { field: "retries", op: "gte", value: 3 },
        ],
        actionKind: "open_war_room",
        dedupKeyTemplate: null,
        cooldownSeconds: 300,
        maxFiresPerHour: 12,
      },
      {
        eventSource: "task_failed",
        eventKey: "prod.deploy.web",
        payload: { severity: "warning", retries: 5 },
      },
    );

    expect(res.outcome).toBe("not_matched");
    expect(res.sourceMatched).toBe(true);
    expect(res.patternMatched).toBe(true);
    expect(res.conditionsMatched).toBe(false);
    expect(res.conditionTraces).toHaveLength(2);
    expect(res.conditionTraces[0].passed).toBe(false);
    expect(res.conditionTraces[1].passed).toBe(true);
  });
});

// ─── 4. Service CRUD, Project/Creator Scoping, Simulate & Live Evaluate ──────

describe("AutomationRulesService end-to-end behavior", () => {
  it("defaults enabled=false on create, audits create/update/delete, and cascades evaluations on delete", async () => {
    const h = createHarness();

    const created = await h.service.createRule(
      {
        name: "Deploy failure war room",
        eventSource: "task_failed",
        eventPattern: "prod.deploy.*",
        conditions: [{ field: "severity", op: "eq", value: "critical" }],
        actionKind: "open_war_room",
        actionConfig: { severity: "sev1", titleTemplate: "Deploy failed" },
        dedupKeyTemplate: "{{eventKey}}:{{payload.service}}",
      },
      ADMIN_USER,
    );

    expect(created.enabled).toBe(false);
    expect(created.cooldownSeconds).toBe(300);
    expect(created.maxFiresPerHour).toBe(12);
    expect(created.createdBy).toBe(ADMIN_USER.id);
    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]).toMatchObject({
      action: "automation_rule.create",
      resource: AUTOMATION_RULES_AUDIT_RESOURCE,
      resourceId: created.id,
      userId: ADMIN_USER.id,
    });

    const updated = await h.service.updateRule(
      created.id,
      { enabled: true, cooldownSeconds: 120 },
      ADMIN_USER,
    );
    expect(updated.enabled).toBe(true);
    expect(updated.cooldownSeconds).toBe(120);
    expect(h.auditLogs[1].action).toBe("automation_rule.update");

    // Switching actionKind without compatible actionConfig must reject with 400
    await expect(
      h.service.updateRule(
        created.id,
        { actionKind: "trigger_sop" },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Seed an evaluation row and verify detail + cascade delete
    await h.service.evaluateEvent({
      eventSource: "task_failed",
      eventKey: "prod.deploy.web",
      payload: { severity: "critical", service: "web" },
    });
    expect(h.evalStore.size).toBe(1);

    const detail = await h.service.getRuleDetail(created.id, {}, ADMIN_USER);
    expect(detail.recentEvaluations).toHaveLength(1);
    expect(detail.recentEvaluations[0].outcome).toBe("matched_fired");

    const deleted = await h.service.deleteRule(created.id, ADMIN_USER);
    expect(deleted).toEqual({ deleted: true, id: created.id });
    expect(h.evalStore.size).toBe(0);
    expect(h.auditLogs[2].action).toBe("automation_rule.delete");

    await expect(
      h.service.getRuleDetail(created.id, {}, ADMIN_USER),
    ).rejects.toThrow(NotFoundException);
  });

  it("enforces fail-closed project/creator scoping for non-ADMIN users on list, detail, and simulate", async () => {
    const h = createHarness({
      memberProjectsByUser: {
        [REGULAR_USER.id]: [PROJECT_A_ID],
      },
    });

    const globalRule = await h.service.createRule(
      {
        name: "Global quota rule",
        eventSource: "quota_alert",
        eventPattern: "quota.*",
        actionKind: "send_briefing",
        actionConfig: { channel: "inbox" },
      },
      ADMIN_USER,
    );

    const projectARule = await h.service.createRule(
      {
        name: "Project A rule",
        projectId: PROJECT_A_ID,
        eventSource: "task_failed",
        eventPattern: "projA.*",
        actionKind: "open_war_room",
      },
      ADMIN_USER,
    );

    const projectBRule = await h.service.createRule(
      {
        name: "Project B secret rule",
        projectId: PROJECT_B_ID,
        eventSource: "task_failed",
        eventPattern: "projB.*",
        actionKind: "open_war_room",
      },
      ADMIN_USER,
    );

    // ADMIN sees all 3 rules
    const adminList = await h.service.listRules({}, ADMIN_USER);
    expect(adminList.total).toBe(3);

    // REGULAR_USER only sees global + Project A (NOT Project B)
    const userList = await h.service.listRules({}, REGULAR_USER);
    expect(userList.total).toBe(2);
    expect(userList.items.map((r) => r.id).sort()).toEqual(
      [globalRule.id, projectARule.id].sort(),
    );

    // Requesting non-member projectId throws ForbiddenException
    await expect(
      h.service.listRules({ projectId: PROJECT_B_ID }, REGULAR_USER),
    ).rejects.toThrow(ForbiddenException);

    // Accessing out-of-scope rule detail throws ForbiddenException
    await expect(
      h.service.getRuleDetail(projectBRule.id, {}, REGULAR_USER),
    ).rejects.toThrow(ForbiddenException);

    // Simulating out-of-scope ruleId throws ForbiddenException
    await expect(
      h.service.simulate(
        {
          ruleId: projectBRule.id,
          eventSource: "task_failed",
          eventKey: "projB.api",
        },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Simulating all visible rules excludes Project B
    const simAll = await h.service.simulate(
      {
        eventSource: "task_failed",
        eventKey: "projB.api",
      },
      REGULAR_USER,
    );
    expect(simAll.results.map((r) => r.ruleId)).not.toContain(projectBRule.id);
  });

  it("performs zero-write simulation with full condition trace and suppression verdicts", async () => {
    const h = createHarness();

    const rule = await h.service.createRule(
      {
        name: "SOP retry storm guard",
        enabled: true,
        eventSource: "sop_failed",
        eventPattern: "prod.sop.*",
        conditions: [
          { field: "severity", op: "eq", value: "critical" },
          { field: "attempts", op: "gte", value: 2 },
        ],
        actionKind: "trigger_sop",
        actionConfig: { sopId: SOP_ID },
        dedupKeyTemplate: "{{eventKey}}:{{payload.host}}",
        cooldownSeconds: 300,
        maxFiresPerHour: 2,
      },
      ADMIN_USER,
    );

    const beforeWrites = h.getWriteCounts();
    const beforeAuditLen = h.auditLogs.length;

    const nowMs = Date.now();
    const simDedup = await h.service.simulate(
      {
        ruleId: rule.id,
        eventSource: "sop_failed",
        eventKey: "prod.sop.db-failover",
        payload: { severity: "critical", attempts: 3, host: "db-01" },
        recentDedupKeys: ["prod.sop.db-failover:db-01"],
      },
      REGULAR_USER,
    );

    expect(simDedup.evaluatedCount).toBe(1);
    expect(simDedup.suppressedCount).toBe(1);
    expect(simDedup.wouldFireCount).toBe(0);
    expect(simDedup.results[0].outcome).toBe("suppressed_dedup");
    expect(simDedup.results[0].conditionTraces).toEqual([
      {
        field: "severity",
        op: "eq",
        expected: "critical",
        actual: "critical",
        passed: true,
      },
      {
        field: "attempts",
        op: "gte",
        expected: 2,
        actual: 3,
        passed: true,
      },
    ]);

    const simRateCap = await h.service.simulate(
      {
        ruleId: rule.id,
        eventSource: "sop_failed",
        eventKey: "prod.sop.db-failover",
        payload: { severity: "critical", attempts: 3, host: "db-02" },
        recentFireTimestamps: [nowMs - 2_000_000, nowMs - 600_000],
        recentDedupKeys: [],
      },
      REGULAR_USER,
    );
    expect(simRateCap.results[0].outcome).toBe("suppressed_rate_cap");
    expect(simRateCap.results[0].suppression.rateCapHit).toBe(true);

    // Strict zero-write proof
    expect(h.getWriteCounts()).toEqual(beforeWrites);
    expect(h.auditLogs.length).toBe(beforeAuditLen);
    expect(h.firedEvents).toHaveLength(0);
    expect(h.evalStore.size).toBe(0);
  });

  it("stops live alert storms via dedup, cooldown, and hourly cap while recording evaluations & updating counters", async () => {
    const h = createHarness();

    const rule = await h.service.createRule(
      {
        name: "Live storm breaker",
        enabled: true,
        eventSource: "webhook_inbound",
        eventPattern: "alert.prod.*",
        conditions: [
          { field: "severity", op: "in", value: ["high", "critical"] },
        ],
        actionKind: "wake_employee",
        actionConfig: { employeeId: EMPLOYEE_ID },
        dedupKeyTemplate: "{{payload.incidentId}}",
        cooldownSeconds: 120,
        maxFiresPerHour: 2,
      },
      ADMIN_USER,
    );

    const t0 = Date.UTC(2026, 11, 27, 14, 0, 0);

    // Fire #1: clean match
    const r1 = await h.service.evaluateEvent({
      eventSource: "webhook_inbound",
      eventKey: "alert.prod.cpu",
      payload: { severity: "critical", incidentId: "inc-1" },
      occurredAt: t0,
    });
    expect(r1.firedCount).toBe(1);
    expect(h.firedEvents).toHaveLength(1);
    expect(h.firedEvents[0].ruleId).toBe(rule.id);

    // Event #2 (+10s, same incidentId): suppressed by dedup
    const r2 = await h.service.evaluateEvent({
      eventSource: "webhook_inbound",
      eventKey: "alert.prod.cpu",
      payload: { severity: "critical", incidentId: "inc-1" },
      occurredAt: t0 + 10_000,
    });
    expect(r2.suppressedCount).toBe(1);
    expect(r2.results[0].outcome).toBe("suppressed_dedup");

    // Event #3 (+30s, different incidentId, still within 120s cooldown): suppressed by cooldown
    const r3 = await h.service.evaluateEvent({
      eventSource: "webhook_inbound",
      eventKey: "alert.prod.mem",
      payload: { severity: "high", incidentId: "inc-2" },
      occurredAt: t0 + 30_000,
    });
    expect(r3.suppressedCount).toBe(1);
    expect(r3.results[0].outcome).toBe("suppressed_cooldown");

    // Event #4 (+180s, past 120s cooldown, new incidentId): fires (#2 in hour)
    const r4 = await h.service.evaluateEvent({
      eventSource: "webhook_inbound",
      eventKey: "alert.prod.disk",
      payload: { severity: "high", incidentId: "inc-3" },
      occurredAt: t0 + 180_000,
    });
    expect(r4.firedCount).toBe(1);
    expect(h.firedEvents).toHaveLength(2);

    // Event #5 (+400s, past 120s cooldown, new incidentId, but 2/2 hourly cap hit): suppressed by rate cap
    const r5 = await h.service.evaluateEvent({
      eventSource: "webhook_inbound",
      eventKey: "alert.prod.net",
      payload: { severity: "critical", incidentId: "inc-4" },
      occurredAt: t0 + 400_000,
    });
    expect(r5.suppressedCount).toBe(1);
    expect(r5.results[0].outcome).toBe("suppressed_rate_cap");

    const updatedRule = await h.service.getRuleDetail(rule.id, {}, ADMIN_USER);
    expect(updatedRule.suppressedCount).toBe(3);
    expect(updatedRule.firesLastHour).toBe(2);
    expect(updatedRule.recentEvaluations).toHaveLength(5);
  });
});
