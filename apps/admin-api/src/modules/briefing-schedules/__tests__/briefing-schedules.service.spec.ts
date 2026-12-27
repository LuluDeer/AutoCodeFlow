// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1217 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { randomUUID } from "node:crypto";

import { BadRequestException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import axios from "axios";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddBriefingSchedules1790000000429 } from "../../../migrations/1790000000429-AddBriefingSchedules";
import type { AuditLogPayload } from "../../audit/audit.service";
import {
  AlertChannel,
  NotificationService,
} from "../../notification/notification.service";
import { UserNotificationService } from "../../user-notification/user-notification.service";
import { UserRole } from "../../users/entities/user.entity";
import { BriefingSchedulesController } from "../briefing-schedules.controller";
import { BriefingSchedulesService } from "../briefing-schedules.service";
import { BriefingSchedule } from "../entities/briefing-schedule.entity";
import {
  computeNextBriefingRun,
  computeNextBriefingRuns,
  matchesBriefingCronAt,
  parseBriefingCron,
  redactDeliveryTarget,
} from "../renderer.util";

jest.mock("axios", () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
  },
}));

const mockedAxiosPost = axios.post as jest.Mock;

const ADMIN_USER: AuthUser = {
  id: 7,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

interface InMemoryRepoHarness {
  rows: Map<string, BriefingSchedule>;
  repo: {
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    findAndCount: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
}

function createInMemoryRepo(): InMemoryRepoHarness {
  const rows = new Map<string, BriefingSchedule>();

  const matchesWhere = (
    row: BriefingSchedule,
    where?: Record<string, unknown>,
  ): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if ((row as unknown as Record<string, unknown>)[k] !== v) return false;
    }
    return true;
  };

  const repo = {
    create: jest.fn((partial: Partial<BriefingSchedule>) => {
      const now = new Date();
      return {
        id: partial.id ?? randomUUID(),
        name: partial.name ?? "",
        digestKind: partial.digestKind ?? "ops_briefing",
        enabled: partial.enabled ?? true,
        cronExpr: partial.cronExpr ?? "0 9 * * *",
        timezone: partial.timezone ?? "Asia/Shanghai",
        windowHours: partial.windowHours ?? 24,
        projectId: partial.projectId ?? null,
        deliveryChannel: partial.deliveryChannel ?? "inbox",
        deliveryTarget: partial.deliveryTarget ?? "admins",
        onlyIfAnomalies: partial.onlyIfAnomalies ?? false,
        lastRunAt: partial.lastRunAt ?? null,
        lastStatus: partial.lastStatus ?? null,
        lastSummary: partial.lastSummary ?? null,
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      } as BriefingSchedule;
    }),
    save: jest.fn(async (entity: BriefingSchedule) => {
      const stored: BriefingSchedule = {
        ...entity,
        id: entity.id || randomUUID(),
        updatedAt: new Date(),
      };
      rows.set(stored.id, stored);
      return { ...stored };
    }),
    update: jest.fn(
      async (
        criteria: { id: string } | string,
        partial: Partial<BriefingSchedule>,
      ) => {
        const targetId = typeof criteria === "string" ? criteria : criteria.id;
        const existing = rows.get(targetId);
        if (!existing) {
          return { affected: 0 };
        }
        rows.set(targetId, { ...existing, ...partial });
        return { affected: 1 };
      },
    ),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      return [...rows.values()]
        .filter((r) => matchesWhere(r, opts?.where))
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      const found = [...rows.values()].find((r) =>
        matchesWhere(r, opts?.where),
      );
      return found ? { ...found } : null;
    }),
    findAndCount: jest.fn(
      async (opts?: {
        where?: Record<string, unknown>;
        take?: number;
        skip?: number;
      }) => {
        const filtered = [...rows.values()]
          .filter((r) => matchesWhere(r, opts?.where))
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              b.id.localeCompare(a.id),
          );
        const start = opts?.skip ?? 0;
        const sliced =
          opts?.take !== undefined
            ? filtered.slice(start, start + opts.take)
            : filtered.slice(start);
        return [sliced.map((r) => ({ ...r })), filtered.length] as const;
      },
    ),
    delete: jest.fn(async (id: string) => {
      const existed = rows.delete(id);
      return { affected: existed ? 1 : 0 };
    }),
    createQueryBuilder: jest.fn(() => {
      let targetId = "";
      let minuteStart: Date | null = null;
      let nextLastRunAt: Date | null = null;
      const qb = {
        update: () => qb,
        set: (vals: { lastRunAt?: Date }) => {
          nextLastRunAt = vals.lastRunAt ?? null;
          return qb;
        },
        where: (_sql: string, params?: { id?: string }) => {
          if (params?.id) targetId = params.id;
          return qb;
        },
        andWhere: (_sql: string, params?: { minuteStart?: Date }) => {
          if (params?.minuteStart) minuteStart = params.minuteStart;
          return qb;
        },
        execute: async () => {
          const row = rows.get(targetId);
          if (!row || !row.enabled) return { affected: 0 };
          if (
            row.lastRunAt &&
            minuteStart &&
            row.lastRunAt.getTime() >= minuteStart.getTime()
          ) {
            return { affected: 0 };
          }
          if (nextLastRunAt) {
            row.lastRunAt = nextLastRunAt;
          }
          return { affected: 1 };
        },
      };
      return qb;
    }),
  };

  return { rows, repo };
}

function createServiceHarness(opts?: {
  queryHandler?: (sql: string, params?: unknown[]) => unknown;
  allowPrivateNetwork?: boolean;
  userNotificationCreate?: jest.Mock;
  notificationSendToChannels?: jest.Mock;
  isLeader?: boolean;
}) {
  const { rows, repo } = createInMemoryRepo();
  const auditLogs: AuditLogPayload[] = [];
  const dataSourceQuery = jest.fn(async (sql: string, params?: unknown[]) => {
    if (opts?.queryHandler) {
      return opts.queryHandler(sql, params);
    }
    return [];
  });

  const config = {
    get: jest.fn((key: string) => {
      if (key === "notification.allowPrivateNetwork") {
        return opts?.allowPrivateNetwork ?? false;
      }
      return undefined;
    }),
  };

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  };

  const leaderGate = {
    get isLeader() {
      return opts?.isLeader ?? true;
    },
  };

  const userNotifCreate =
    opts?.userNotificationCreate ?? jest.fn(async () => ({ id: randomUUID() }));
  const notifSendToChannels =
    opts?.notificationSendToChannels ??
    jest.fn(async (_payload: unknown, channels: AlertChannel[]) =>
      Object.fromEntries(channels.map((c) => [c, "sent"])),
    );

  const moduleRef = {
    get: jest.fn((token: unknown) => {
      if (token === UserNotificationService) {
        return { create: userNotifCreate };
      }
      if (token === NotificationService) {
        return { sendToChannels: notifSendToChannels };
      }
      return null;
    }),
  };

  const service = new BriefingSchedulesService(
    repo as never,
    { query: dataSourceQuery } as never,
    config as never,
    audit as never,
    leaderGate as never,
    moduleRef as never,
  );

  return {
    service,
    rows,
    repo,
    dataSourceQuery,
    audit,
    auditLogs,
    userNotifCreate,
    notifSendToChannels,
  };
}

describe("BriefingSchedulesService & renderer.util", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxiosPost.mockResolvedValue({ status: 200, data: { ok: true } });
  });

  describe("Migration 1790000000429 symmetry & schema contract", () => {
    it("declares integer created_by, CHECK constraints, and symmetric up/down indexes", async () => {
      const migration = new AddBriefingSchedules1790000000429();
      expect(migration.name).toBe("AddBriefingSchedules1790000000429");
      expect(
        AddBriefingSchedules1790000000429.name.endsWith("1790000000429"),
      ).toBe(true);

      const upSqls: string[] = [];
      const downSqls: string[] = [];
      await migration.up({
        query: async (sql: string) => {
          upSqls.push(sql);
        },
      } as never);
      await migration.down({
        query: async (sql: string) => {
          downSqls.push(sql);
        },
      } as never);

      expect(upSqls[0]).toContain(
        'CREATE TABLE IF NOT EXISTS "briefing_schedules"',
      );
      expect(upSqls[0]).toContain('"created_by" integer NULL');
      expect(upSqls[0]).not.toMatch(/"created_by"\s+uuid/i);
      expect(upSqls[0]).toContain("ops_briefing");
      expect(upSqls[0]).toContain("cost_anomaly");
      expect(upSqls[0]).toContain("failure_pareto");
      expect(upSqls[0]).toContain("duty_summary");

      const createdIndexes = upSqls
        .slice(1)
        .map((s) => s.match(/CREATE INDEX IF NOT EXISTS "([^"]+)"/)?.[1])
        .filter(Boolean);
      const droppedIndexes = downSqls
        .map((s) => s.match(/DROP INDEX IF EXISTS "([^"]+)"/)?.[1])
        .filter(Boolean);
      expect(createdIndexes).toHaveLength(3);
      expect([...droppedIndexes].sort()).toEqual([...createdIndexes].sort());
      expect(downSqls[downSqls.length - 1]).toContain(
        'DROP TABLE IF EXISTS "briefing_schedules"',
      );
    });
  });

  describe("Cron validation, timezone handling & nextRun preview", () => {
    it("validates strict 5-field cron expressions and rejects invalid syntax/impossible dates", () => {
      expect(parseBriefingCron("0 9 * * 1-5")?.canonical).toBe("0 9 * * 1-5");
      expect(parseBriefingCron("15/20 * * * *")?.canonical).toBe(
        "15-59/20 * * * *",
      );
      expect(parseBriefingCron("0 8 * * 7")?.dayOfWeek.has(0)).toBe(true);

      // Invalid expressions
      expect(parseBriefingCron("@daily")).toBeNull();
      expect(parseBriefingCron("0 9 * *")).toBeNull();
      expect(parseBriefingCron("0 0 9 * * *")).toBeNull();
      expect(parseBriefingCron("60 9 * * *")).toBeNull();
      expect(parseBriefingCron("12-5 * * * *")).toBeNull();
      expect(parseBriefingCron("*/0 * * * *")).toBeNull();
      expect(parseBriefingCron("0 9 31 2 *")).toBeNull();
      expect(parseBriefingCron("0 9 31 4 *")).toBeNull();
    });

    it("computes timezone-aware nextRunAt and nextRunsPreview accurately (Asia/Shanghai, UTC, DST)", () => {
      // 2026-06-15 00:30 UTC = 2026-06-15 08:30 Asia/Shanghai
      const from = new Date("2026-06-15T00:30:00.000Z");
      const runs = computeNextBriefingRuns(
        "0 9 * * *",
        "Asia/Shanghai",
        from,
        3,
      );
      expect(runs.map((d) => d.toISOString())).toEqual([
        "2026-06-15T01:00:00.000Z", // 09:00 CST
        "2026-06-16T01:00:00.000Z",
        "2026-06-17T01:00:00.000Z",
      ]);

      // Exact minute matching check
      expect(
        matchesBriefingCronAt(
          "0 9 * * *",
          "Asia/Shanghai",
          new Date("2026-06-15T01:00:45.000Z"),
        ),
      ).toBe(true);
      expect(
        matchesBriefingCronAt(
          "0 9 * * *",
          "Asia/Shanghai",
          new Date("2026-06-15T01:01:00.000Z"),
        ),
      ).toBe(false);

      // DST spring-forward in America/New_York: 2026-03-08 02:00 jumps to 03:00 (02:30 does not exist)
      const beforeDst = new Date("2026-03-08T06:00:00.000Z"); // 01:00 EST
      const dstNext = computeNextBriefingRun(
        "30 2 * * *",
        "America/New_York",
        beforeDst,
      );
      // Must skip non-existent 2026-03-08 02:30 and land on 2026-03-09 02:30 EDT (= 06:30 UTC)
      expect(dstNext?.toISOString()).toBe("2026-03-09T06:30:00.000Z");
    });

    it("rejects invalid cron and invalid IANA timezone with 400 on create", async () => {
      const { service } = createServiceHarness();

      await expect(
        service.create(
          {
            name: "Bad Cron",
            digestKind: "ops_briefing",
            cronExpr: "0 9 31 2 *",
            deliveryChannel: "inbox",
            deliveryTarget: "admins",
          },
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: "BRIEFING_SCHEDULE_INVALID_CRON",
      });

      await expect(
        service.create(
          {
            name: "Bad TZ",
            digestKind: "ops_briefing",
            cronExpr: "0 9 * * *",
            timezone: "Mars/Olympus",
            deliveryChannel: "inbox",
            deliveryTarget: "admins",
          },
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: "BRIEFING_SCHEDULE_INVALID_TIMEZONE",
      });
    });
  });

  describe("Webhook SSRF validation & target secret redaction", () => {
    it("rejects loopback, private LAN, cloud metadata, non-HTTP, and credentialed URLs", async () => {
      const { service } = createServiceHarness({ allowPrivateNetwork: false });

      const blockedUrls = [
        "http://127.0.0.1:8080/hook",
        "http://localhost:3000/hook",
        "http://[::1]/hook",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.12/internal-hook",
        "http://192.168.1.10/hook",
        "http://172.16.0.5/hook",
        "ftp://93.184.216.34/hook",
        "https://user:supersecret@93.184.216.34/hook",
      ];

      for (const url of blockedUrls) {
        let caught: unknown;
        try {
          await service.create(
            {
              name: "SSRF Test",
              digestKind: "ops_briefing",
              cronExpr: "0 9 * * *",
              deliveryChannel: "webhook",
              deliveryTarget: url,
            },
            ADMIN_USER,
          );
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(BadRequestException);
        expect((caught as AppError).getStatus()).toBe(400);
        expect([
          "BRIEFING_SCHEDULE_SSRF_BLOCKED",
          "BRIEFING_SCHEDULE_INVALID_TARGET",
        ]).toContain((caught as AppError).errorCode);
      }
    });

    it("keeps metadata and loopback blocked even when allowPrivateNetwork is enabled", async () => {
      const { service } = createServiceHarness({ allowPrivateNetwork: true });

      // Private LAN allowed when explicitly opted in
      const lanCreated = await service.create(
        {
          name: "LAN Hook",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "webhook",
          deliveryTarget: "https://10.10.20.30/webhook?token=lan_secret_123",
        },
        ADMIN_USER,
      );
      expect(lanCreated.deliveryTarget).toBe(
        "https://10.10.20.30/webhook?token=***",
      );

      // Cloud metadata and loopback MUST still be denied
      for (const alwaysBlocked of [
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1/hook",
      ]) {
        await expect(
          service.create(
            {
              name: "Always Blocked",
              digestKind: "ops_briefing",
              cronExpr: "0 9 * * *",
              deliveryChannel: "webhook",
              deliveryTarget: alwaysBlocked,
            },
            ADMIN_USER,
          ),
        ).rejects.toMatchObject({
          status: 400,
          errorCode: "BRIEFING_SCHEDULE_SSRF_BLOCKED",
        });
      }
    });

    it("prevents SSRF bypass when PATCH switches channel from inbox to webhook", async () => {
      const { service } = createServiceHarness();
      const created = await service.create(
        {
          name: "Initially Inbox",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "inbox",
          deliveryTarget: "admins",
        },
        ADMIN_USER,
      );

      await expect(
        service.update(
          created.id,
          {
            deliveryChannel: "webhook",
            deliveryTarget: "http://169.254.169.254/latest/meta-data/",
          },
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: "BRIEFING_SCHEDULE_SSRF_BLOCKED",
      });
    });

    it("redacts webhook secrets from API responses and audit logs while preserving raw DB value", async () => {
      // Pure util coverage for Slack / Discord / query token / hook path
      expect(
        redactDeliveryTarget(
          "webhook",
          "https://hooks.slack.com/services/T111/B222/secretSlackToken999",
        ),
      ).toEqual({
        masked: "https://hooks.slack.com/services/T111/B222/***",
        wasMasked: true,
      });
      expect(
        redactDeliveryTarget(
          "webhook",
          "https://discord.com/api/webhooks/123456789/discordSuperSecretToken",
        ),
      ).toEqual({
        masked: "https://discord.com/api/webhooks/123456789/***",
        wasMasked: true,
      });
      expect(
        redactDeliveryTarget(
          "webhook",
          "https://93.184.216.34/open-apis/bot/v2/hook/abcdef1234567890?access_token=top_secret&team=sre",
        ),
      ).toEqual({
        masked:
          "https://93.184.216.34/open-apis/bot/v2/hook/***?access_token=***&team=sre",
        wasMasked: true,
      });

      const { service, rows, auditLogs } = createServiceHarness();
      const rawUrl =
        "https://93.184.216.34/hook/supersecrettoken12345?api_key=my_secret_key&env=prod";
      const created = await service.create(
        {
          name: "Ops Webhook",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "webhook",
          deliveryTarget: rawUrl,
        },
        ADMIN_USER,
      );

      expect(created.deliveryTargetMasked).toBe(true);
      expect(created.deliveryTarget).not.toContain("supersecrettoken12345");
      expect(created.deliveryTarget).not.toContain("my_secret_key");
      expect(created.deliveryTarget).toBe(
        "https://93.184.216.34/hook/***?api_key=***&env=prod",
      );

      // DB keeps raw target for actual delivery
      expect(rows.get(created.id)?.deliveryTarget).toBe(rawUrl);

      // Audit detail NEVER stores raw secret
      const createAudit = auditLogs.find(
        (l) => l.action === "briefing_schedules.create",
      );
      expect(createAudit).toBeDefined();
      expect(JSON.stringify(createAudit?.detail)).not.toContain(
        "supersecrettoken12345",
      );
      expect(JSON.stringify(createAudit?.detail)).not.toContain(
        "my_secret_key",
      );

      // List also returns redacted target
      const listed = await service.list();
      expect(listed.total).toBe(1);
      expect(listed.items[0].deliveryTarget).toBe(
        "https://93.184.216.34/hook/***?api_key=***&env=prod",
      );
    });
  });

  describe("All 4 digest kinds, fail-open degradation, preview & quiet-skip", () => {
    it("renders ops_briefing digest with live KPIs and fails open when a table is unavailable", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const { service } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes('FROM "task_executions"')) {
            return [
              { total: 40, succeeded: 37, failed: 3, timeout: 1, running: 2 },
            ];
          }
          if (sql.includes('FROM "agent_approvals"')) {
            return [
              {
                pendingCount: 2,
                oldestCreatedAt: new Date(now.getTime() - 45 * 60_000),
              },
            ];
          }
          if (sql.includes('FROM "agent_sessions"')) {
            return [
              {
                totalInWindow: 12,
                runningCount: 1,
                waitingInputCount: 2,
                succeededCount: 8,
                failedCount: 1,
                budgetExceededCount: 1,
              },
            ];
          }
          if (sql.includes('FROM "employee_trigger_runs"')) {
            throw new Error('relation "employee_trigger_runs" does not exist');
          }
          return [];
        },
      });

      const sched = await service.create(
        {
          name: "Morning Ops",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "inbox",
          deliveryTarget: "admins",
        },
        ADMIN_USER,
        now,
      );

      const preview = await service.preview(sched.id, now);
      expect(preview.scheduleId).toBe(sched.id);
      expect(preview.digestKind).toBe("ops_briefing");
      expect(preview.windowHours).toBe(24);
      expect(preview.hasAnomalies).toBe(true);
      expect(preview.wouldSkipQuiet).toBe(false);
      expect(preview.headline).toContain("3 failed execs");
      expect(preview.markdown).toContain("Operational Briefing — Morning Ops");
      expect(preview.markdown).toContain(
        "Degraded sections (fail-open): employee_trigger_runs",
      );
      expect(
        (preview.metrics as { degradedSections: string[] }).degradedSections,
      ).toEqual(["employee_trigger_runs"]);
    });

    it("renders cost_anomaly digest with token spike ratio, quota rejects, and top models", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      let usageCallIndex = 0;
      const { service } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes('GROUP BY l."providerId", l."model"')) {
            return [
              {
                providerId: "openai",
                model: "gpt-4.1",
                calls: 120,
                failedCalls: 4,
                quotaRejectedCalls: 3,
                tokensIn: 300_000,
                tokensOut: 150_000,
                cachedTokens: 60_000,
              },
            ];
          }
          if (sql.includes('FROM "ai_usage_ledger"')) {
            usageCallIndex += 1;
            if (usageCallIndex === 1) {
              // Current window: 450k tokens vs baseline 200k => 2.25x spike
              return [
                {
                  totalCalls: 120,
                  failedCalls: 4,
                  quotaRejectedCalls: 3,
                  tokensIn: 300_000,
                  tokensOut: 150_000,
                  cachedTokens: 60_000,
                  avgLatencyMs: 820,
                  fallbackHopsTotal: 5,
                },
              ];
            }
            return [
              {
                totalCalls: 60,
                failedCalls: 0,
                quotaRejectedCalls: 0,
                tokensIn: 140_000,
                tokensOut: 60_000,
                cachedTokens: 20_000,
                avgLatencyMs: 700,
                fallbackHopsTotal: 0,
              },
            ];
          }
          if (sql.includes("budget_exceeded")) {
            return [{ count: 2 }];
          }
          return [];
        },
      });

      const sched = await service.create(
        {
          name: "AI Spend Watch",
          digestKind: "cost_anomaly",
          cronExpr: "0 */6 * * *",
          windowHours: 6,
          deliveryChannel: "inbox",
          deliveryTarget: "user:7",
        },
        ADMIN_USER,
        now,
      );

      const preview = await service.preview(sched.id, now);
      expect(preview.digestKind).toBe("cost_anomaly");
      expect(preview.hasAnomalies).toBe(true);
      expect(preview.markdown).toContain("2.25x");
      expect(preview.markdown).toContain("gpt-4.1");
      expect(
        (preview.metrics as { tokenSpikeRatio: number }).tokenSpikeRatio,
      ).toBe(2.25);
      expect(
        (preview.metrics as { budgetBreachedSessions: number })
          .budgetBreachedSessions,
      ).toBe(2);
    });

    it("renders failure_pareto digest with Pareto cumulative percentages and scrubbed errors", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const { service } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes("WITH ranked AS")) {
            return [
              {
                taskId: "11111111-1111-4111-8111-111111111111",
                taskName: "sync-orders",
                failCount: 8,
                lastError:
                  "Authorization: Bearer sk-proj-1234567890abcdef1234567890 failed",
              },
              {
                taskId: "22222222-2222-4222-8222-222222222222",
                taskName: "export-metrics",
                failCount: 2,
                lastError: "ETIMEDOUT",
              },
            ];
          }
          if (sql.includes("GROUP BY 1")) {
            return [
              { reason: "timeout", count: 6 },
              { reason: "script_error", count: 4 },
            ];
          }
          if (sql.includes('FROM "task_executions"')) {
            return [
              { total: 100, succeeded: 90, failed: 10, timeout: 6, running: 0 },
            ];
          }
          if (sql.includes('FROM "agent_sessions"')) {
            return [
              {
                totalInWindow: 5,
                runningCount: 0,
                waitingInputCount: 0,
                succeededCount: 4,
                failedCount: 1,
                budgetExceededCount: 0,
              },
            ];
          }
          return [];
        },
      });

      const sched = await service.create(
        {
          name: "Daily Failure Pareto",
          digestKind: "failure_pareto",
          cronExpr: "0 8 * * *",
          deliveryChannel: "inbox",
          deliveryTarget: "admins",
        },
        ADMIN_USER,
        now,
      );

      const preview = await service.preview(sched.id, now);
      expect(preview.digestKind).toBe("failure_pareto");
      expect(preview.hasAnomalies).toBe(true);
      expect(preview.markdown).toContain("sync-orders");
      expect(preview.markdown).toContain("80%");
      expect(preview.markdown).toContain("100%");
      // Secret in error message MUST be scrubbed
      expect(preview.markdown).not.toContain(
        "sk-proj-1234567890abcdef1234567890",
      );
    });

    it("renders duty_summary digest with trigger runs, pending approval tools, and duty sessions", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const { service } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes('AVG(r."durationMs")')) {
            return [
              {
                totalRuns: 20,
                succeededRuns: 17,
                failedRuns: 2,
                skippedRuns: 1,
                runningRuns: 0,
                avgDurationMs: 1450,
              },
            ];
          }
          if (sql.includes('r."errorSummary"')) {
            return [
              {
                triggerId: "trig-1",
                employeeId: "emp-1",
                status: "failed",
                errorSummary: "executor offline",
                skipReason: null,
              },
            ];
          }
          if (sql.includes('GROUP BY a."toolName"')) {
            return [{ toolName: "deploy_release", pendingCount: 3 }];
          }
          if (sql.includes('FROM "agent_approvals"')) {
            return [
              {
                pendingCount: 3,
                oldestCreatedAt: new Date(now.getTime() - 20 * 60_000),
              },
            ];
          }
          if (sql.includes('FROM "agent_sessions"')) {
            return [
              {
                totalInWindow: 6,
                runningCount: 1,
                waitingInputCount: 1,
                succeededCount: 3,
                failedCount: 1,
                budgetExceededCount: 0,
              },
            ];
          }
          return [];
        },
      });

      const sched = await service.create(
        {
          name: "Duty Shift Digest",
          digestKind: "duty_summary",
          cronExpr: "0 18 * * *",
          deliveryChannel: "inbox",
          deliveryTarget: "admins",
        },
        ADMIN_USER,
        now,
      );

      const preview = await service.preview(sched.id, now);
      expect(preview.digestKind).toBe("duty_summary");
      expect(preview.hasAnomalies).toBe(true);
      expect(preview.markdown).toContain("Duty Operations Summary");
      expect(preview.markdown).toContain("deploy_release");
      expect(preview.markdown).toContain("executor offline");
    });

    it("preview has zero side effects and runNow honors onlyIfAnomalies quiet-skip (NO_ANOMALIES)", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const { service, rows, auditLogs } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes('FROM "task_executions"')) {
            return [
              { total: 15, succeeded: 15, failed: 0, timeout: 0, running: 0 },
            ];
          }
          if (sql.includes('FROM "agent_approvals"')) {
            return [{ pendingCount: 0, oldestCreatedAt: null }];
          }
          if (sql.includes('FROM "agent_sessions"')) {
            return [
              {
                totalInWindow: 3,
                runningCount: 0,
                waitingInputCount: 0,
                succeededCount: 3,
                failedCount: 0,
                budgetExceededCount: 0,
              },
            ];
          }
          if (sql.includes('FROM "employee_trigger_runs"')) {
            return [
              {
                totalRuns: 5,
                succeededRuns: 5,
                failedRuns: 0,
                skippedRuns: 0,
                runningRuns: 0,
                avgDurationMs: 200,
              },
            ];
          }
          return [];
        },
      });

      const sched = await service.create(
        {
          name: "Quiet Ops Watch",
          digestKind: "ops_briefing",
          cronExpr: "0 * * * *",
          deliveryChannel: "webhook",
          deliveryTarget: "https://93.184.216.34/hook/tok_123456789012",
          onlyIfAnomalies: true,
        },
        ADMIN_USER,
        now,
      );

      const auditCountAfterCreate = auditLogs.length;

      // Preview MUST have zero side effects
      const preview = await service.preview(sched.id, now);
      expect(preview.hasAnomalies).toBe(false);
      expect(preview.wouldSkipQuiet).toBe(true);
      expect(mockedAxiosPost).not.toHaveBeenCalled();
      expect(rows.get(sched.id)?.lastRunAt).toBeNull();
      expect(rows.get(sched.id)?.lastStatus).toBeNull();
      expect(auditLogs.length).toBe(auditCountAfterCreate);

      // runNow MUST skip quietly without sending webhook and persist skipped_quiet
      const runResult = await service.runNow(sched.id, ADMIN_USER, now);
      expect(runResult.status).toBe("skipped_quiet");
      expect(runResult.reason).toBe("NO_ANOMALIES");
      expect(runResult.delivered).toBe(false);
      expect(runResult.hasAnomalies).toBe(false);
      expect(mockedAxiosPost).not.toHaveBeenCalled();

      const persisted = rows.get(sched.id)!;
      expect(persisted.lastStatus).toBe("skipped_quiet");
      expect(persisted.lastRunAt?.toISOString()).toBe(now.toISOString());
      expect(persisted.lastSummary).toContain("NO_ANOMALIES");

      const runAudit = auditLogs.find(
        (l) => l.action === "briefing_schedules.run",
      );
      expect(runAudit).toBeDefined();
      expect(runAudit?.detail).toMatchObject({
        status: "skipped_quiet",
        reason: "NO_ANOMALIES",
        delivered: false,
      });
    });

    it("delivers webhook when anomalies exist (or onlyIfAnomalies=false), updates status, and writes audit", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const { service, rows, auditLogs } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes('FROM "task_executions"')) {
            return [
              { total: 10, succeeded: 8, failed: 2, timeout: 0, running: 0 },
            ];
          }
          return [];
        },
      });

      const sched = await service.create(
        {
          name: "Alerting Webhook",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "webhook",
          deliveryTarget: "https://93.184.216.34/hook/secret_token_999999",
          onlyIfAnomalies: true,
        },
        ADMIN_USER,
        now,
      );

      const res = await service.runNow(sched.id, ADMIN_USER, now);
      expect(res.status).toBe("sent");
      expect(res.delivered).toBe(true);
      expect(res.hasAnomalies).toBe(true);
      expect(res.deliveryTarget).toBe("https://93.184.216.34/hook/***");
      expect(mockedAxiosPost).toHaveBeenCalledTimes(1);
      expect(mockedAxiosPost.mock.calls[0][0]).toBe(
        "https://93.184.216.34/hook/secret_token_999999",
      );
      expect(mockedAxiosPost.mock.calls[0][2]).toMatchObject({
        maxRedirects: 0,
      });

      expect(rows.get(sched.id)?.lastStatus).toBe("sent");
      expect(auditLogs.some((l) => l.action === "briefing_schedules.run")).toBe(
        true,
      );
    });

    it("delivers via inbox, im_route, and email channels and supports CRUD update/delete audits", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const { service, auditLogs, userNotifCreate, notifSendToChannels } =
        createServiceHarness({
          queryHandler: (sql) => {
            if (sql.includes('FROM "users"')) {
              return [{ id: 1 }, { id: 7 }];
            }
            return [];
          },
        });

      const inboxSched = await service.create(
        {
          name: "Admin Inbox Digest",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "inbox",
          deliveryTarget: "admins",
        },
        ADMIN_USER,
        now,
      );
      const inboxRun = await service.runNow(inboxSched.id, ADMIN_USER, now);
      expect(inboxRun.status).toBe("sent");
      expect(userNotifCreate).toHaveBeenCalledTimes(2);

      const updated = await service.update(
        inboxSched.id,
        {
          deliveryChannel: "email",
          deliveryTarget: "sre@example.com",
        },
        ADMIN_USER,
        now,
      );
      expect(updated.deliveryChannel).toBe("email");
      expect(
        auditLogs.some((l) => l.action === "briefing_schedules.update"),
      ).toBe(true);

      const emailRun = await service.runNow(inboxSched.id, ADMIN_USER, now);
      expect(emailRun.status).toBe("sent");
      expect(notifSendToChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          vars: expect.objectContaining({ recipient: "sre@example.com" }),
        }),
        [AlertChannel.EMAIL],
        undefined,
        { emailTo: "sre@example.com" },
      );

      const imSched = await service.create(
        {
          name: "WeCom Ops Route",
          digestKind: "duty_summary",
          cronExpr: "0 18 * * *",
          deliveryChannel: "im_route",
          deliveryTarget: "wecom",
        },
        ADMIN_USER,
        now,
      );
      const imRun = await service.runNow(imSched.id, ADMIN_USER, now);
      expect(imRun.status).toBe("sent");
      expect(notifSendToChannels).toHaveBeenCalledWith(expect.any(Object), [
        AlertChannel.WECOM,
      ]);

      const deleted = await service.remove(imSched.id, ADMIN_USER);
      expect(deleted).toEqual({ deleted: true, id: imSched.id });
      expect(
        auditLogs.some((l) => l.action === "briefing_schedules.delete"),
      ).toBe(true);
    });

    it("sweepDueSchedulesBody runs due enabled schedules once per minute and skips non-due ones", async () => {
      // 2026-12-26 01:00 UTC = 2026-12-26 09:00 Asia/Shanghai
      const tickTime = new Date("2026-12-26T01:00:15.000Z");
      const { service, userNotifCreate } = createServiceHarness({
        queryHandler: (sql) => {
          if (sql.includes('FROM "users"')) return [{ id: 7 }];
          return [];
        },
      });

      await service.create(
        {
          name: "Due At 09:00 CST",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          timezone: "Asia/Shanghai",
          deliveryChannel: "inbox",
          deliveryTarget: "user:7",
        },
        ADMIN_USER,
        tickTime,
      );

      await service.create(
        {
          name: "Not Due (10:00 CST)",
          digestKind: "ops_briefing",
          cronExpr: "0 10 * * *",
          timezone: "Asia/Shanghai",
          deliveryChannel: "inbox",
          deliveryTarget: "user:7",
        },
        ADMIN_USER,
        tickTime,
      );

      const firstSweep = await service.sweepDueSchedulesBody(tickTime);
      expect(firstSweep).toBe(1);
      expect(userNotifCreate).toHaveBeenCalledTimes(1);

      // Re-running within the same minute must NOT double-send
      const secondSweep = await service.sweepDueSchedulesBody(
        new Date("2026-12-26T01:00:45.000Z"),
      );
      expect(secondSweep).toBe(0);
      expect(userNotifCreate).toHaveBeenCalledTimes(1);
    });

    it("delivers email briefings through NotificationService with EmailChannel.send receiving configOverride.to === schedule.deliveryTarget", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      const emailChannelSend = jest.fn(async () => "sent" as const);
      const noopChannel = { send: jest.fn(async () => "skipped" as const) };
      const realNotificationService = new NotificationService(
        noopChannel as never,
        noopChannel as never,
        { send: emailChannelSend } as never,
        noopChannel as never,
        noopChannel as never,
        noopChannel as never,
      );

      const { service } = createServiceHarness({
        notificationSendToChannels: jest.fn(
          (
            payload: Parameters<NotificationService["sendToChannels"]>[0],
            channels: AlertChannel[],
            webhookUrl?: string,
            options?: { emailTo?: string },
          ) =>
            realNotificationService.sendToChannels(
              payload,
              channels,
              webhookUrl,
              options,
            ),
        ),
      });

      const sched = await service.create(
        {
          name: "SRE Email Briefing",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "email",
          deliveryTarget: "oncall-sre@example.com",
        },
        ADMIN_USER,
        now,
      );

      const run = await service.runNow(sched.id, ADMIN_USER, now);
      expect(run.status).toBe("sent");
      expect(run.delivered).toBe(true);
      expect(emailChannelSend).toHaveBeenCalledTimes(1);
      expect(emailChannelSend).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.any(String),
          content: expect.any(String),
        }),
        { to: "oncall-sre@example.com" },
      );
    });

    it("persists run state via targeted repo.update (not stale repo.save), preserving concurrent PATCH edits and DELETEs", async () => {
      const now = new Date("2026-12-26T10:00:00.000Z");
      let resolveDelivery!: () => void;
      const slowDeliveryStarted = new Promise<void>((resolve) => {
        mockedAxiosPost.mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((done) => {
            resolveDelivery = done;
          });
          return { status: 200, data: { ok: true } };
        });
      });

      const { service, repo, rows } = createServiceHarness();
      const sched = await service.create(
        {
          name: "Slow Webhook Briefing",
          digestKind: "ops_briefing",
          cronExpr: "0 9 * * *",
          deliveryChannel: "webhook",
          deliveryTarget: "https://93.184.216.34/hook/tok_slow_delivery",
        },
        ADMIN_USER,
        now,
      );

      repo.save.mockClear();
      repo.update.mockClear();

      const pendingRun = service.runNow(sched.id, ADMIN_USER, now);
      await slowDeliveryStarted;

      // Concurrent PATCH disables schedule & edits cronExpr while delivery is in flight
      await service.update(
        sched.id,
        { enabled: false, cronExpr: "30 10 * * *" },
        ADMIN_USER,
        now,
      );
      repo.save.mockClear();

      resolveDelivery();
      const result = await pendingRun;
      expect(result.status).toBe("sent");

      // Delivery finalization MUST call targeted repo.update, never full-entity repo.save
      expect(repo.save).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenCalledTimes(1);
      expect(repo.update).toHaveBeenCalledWith(
        { id: sched.id },
        {
          lastRunAt: now,
          lastStatus: "sent",
          lastSummary: expect.any(String),
          updatedAt: now,
        },
      );

      // Concurrent PATCH edits remain intact
      const latest = rows.get(sched.id);
      expect(latest?.enabled).toBe(false);
      expect(latest?.cronExpr).toBe("30 10 * * *");
      expect(latest?.lastStatus).toBe("sent");

      // Also verify concurrent DELETE during delivery is NOT resurrected
      let resolveSecondDelivery!: () => void;
      const secondStarted = new Promise<void>((resolve) => {
        mockedAxiosPost.mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((done) => {
            resolveSecondDelivery = done;
          });
          return { status: 200, data: { ok: true } };
        });
      });

      const pendingDeletedRun = service.runNow(sched.id, ADMIN_USER, now);
      await secondStarted;
      await service.remove(sched.id, ADMIN_USER);
      expect(rows.has(sched.id)).toBe(false);

      resolveSecondDelivery();
      await pendingDeletedRun;
      expect(rows.has(sched.id)).toBe(false);
    });
  });

  describe("Controller RBAC metadata invariants", () => {
    it("applies exact @Roles and never combines @Roles with @WriteGuard", () => {
      const reflector = new Reflector();
      const proto = BriefingSchedulesController.prototype;

      const getRoles = (method: keyof BriefingSchedulesController) =>
        reflector.get<UserRole[]>(ROLES_KEY, proto[method]);
      const getWriteGuard = (method: keyof BriefingSchedulesController) =>
        reflector.get(WRITE_GUARD_KEY, proto[method]);

      expect(getRoles("list")).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(getRoles("preview")).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(getRoles("create")).toEqual([UserRole.ADMIN]);
      expect(getRoles("update")).toEqual([UserRole.ADMIN]);
      expect(getRoles("remove")).toEqual([UserRole.ADMIN]);
      expect(getRoles("runNow")).toEqual([UserRole.ADMIN]);

      for (const method of [
        "list",
        "create",
        "update",
        "remove",
        "preview",
        "runNow",
      ] as const) {
        expect(getWriteGuard(method)).toBeUndefined();
      }
    });
  });
});
