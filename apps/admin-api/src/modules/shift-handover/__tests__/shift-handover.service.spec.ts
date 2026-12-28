import "reflect-metadata";
import { Global, Logger, Module } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { getDataSourceToken } from "@nestjs/typeorm";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  GenerateShiftHandoverDto,
  SHIFT_HANDOVER_MAX_ITEMS,
  SHIFT_HANDOVER_MAX_NOTE_LENGTH,
} from "../dto/shift-handover.dto";
import { ShiftHandoverController } from "../shift-handover.controller";
import { ShiftHandoverModule } from "../shift-handover.module";
import {
  canonicalJson,
  clampShiftHandoverWindowHours,
  computeShiftHandoverIntegritySha256,
  normalizeShiftHandoverLang,
  sanitizeShiftHandoverInline,
  sanitizeShiftHandoverNote,
  ShiftHandoverService,
  type ShiftHandoverIntegrityPayload,
} from "../shift-handover.service";

const NOW = new Date("2026-12-26T20:00:00.000Z");
const SESSION_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_2 = "22222222-2222-4222-8222-222222222222";
const TASK_1 = "33333333-3333-4333-8333-333333333333";
const EXEC_1 = "44444444-4444-4444-8444-444444444444";
const TASK_2 = "55555555-5555-4555-8555-555555555555";
const EXEC_2 = "66666666-6666-4666-8666-666666666666";
const TRIGGER_1 = "77777777-7777-4777-8777-777777777777";
const TRIGGER_2 = "88888888-8888-4888-8888-888888888888";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "sre-lead",
  email: "sre-lead@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeMockDataSource(
  handler: (sql: string, params?: unknown[]) => Promise<unknown[]> | unknown[],
): DataSource {
  return {
    query: jest.fn(async (sql: string, params?: unknown[]) =>
      handler(sql, params),
    ),
  } as unknown as DataSource;
}

describe("ShiftHandover DTO validation & pure helpers", () => {
  it("validates GenerateShiftHandoverDto bounds and rejects invalid inputs", async () => {
    const emptyErrors = await validate(
      plainToInstance(GenerateShiftHandoverDto, {}),
    );
    expect(emptyErrors).toHaveLength(0);

    const validErrors = await validate(
      plainToInstance(GenerateShiftHandoverDto, {
        windowHours: 24,
        outgoingNote: "Watch payment-sync worker after 02:00 UTC maintenance.",
        lang: "en",
        includeCompletedSummary: true,
      }),
    );
    expect(validErrors).toHaveLength(0);

    const lowWindow = await validate(
      plainToInstance(GenerateShiftHandoverDto, { windowHours: 0 }),
    );
    expect(lowWindow.some((e) => e.property === "windowHours")).toBe(true);

    const highWindow = await validate(
      plainToInstance(GenerateShiftHandoverDto, { windowHours: 73 }),
    );
    expect(highWindow.some((e) => e.property === "windowHours")).toBe(true);

    const floatWindow = await validate(
      plainToInstance(GenerateShiftHandoverDto, { windowHours: 12.5 }),
    );
    expect(floatWindow.some((e) => e.property === "windowHours")).toBe(true);

    const longNote = await validate(
      plainToInstance(GenerateShiftHandoverDto, {
        outgoingNote: "x".repeat(SHIFT_HANDOVER_MAX_NOTE_LENGTH + 1),
      }),
    );
    expect(longNote.some((e) => e.property === "outgoingNote")).toBe(true);

    const badLang = await validate(
      plainToInstance(GenerateShiftHandoverDto, { lang: "fr" }),
    );
    expect(badLang.some((e) => e.property === "lang")).toBe(true);

    const badBool = await validate(
      plainToInstance(GenerateShiftHandoverDto, {
        includeCompletedSummary: "yes",
      }),
    );
    expect(badBool.some((e) => e.property === "includeCompletedSummary")).toBe(
      true,
    );
  });

  it("clamps windowHours to [1, 72] with default 12 and normalizes lang", () => {
    expect(clampShiftHandoverWindowHours(undefined)).toBe(12);
    expect(clampShiftHandoverWindowHours(Number.NaN)).toBe(12);
    expect(clampShiftHandoverWindowHours(0)).toBe(1);
    expect(clampShiftHandoverWindowHours(-5)).toBe(1);
    expect(clampShiftHandoverWindowHours(72)).toBe(72);
    expect(clampShiftHandoverWindowHours(120)).toBe(72);
    expect(clampShiftHandoverWindowHours(8.9)).toBe(8);

    expect(normalizeShiftHandoverLang(undefined)).toBe("zh");
    expect(normalizeShiftHandoverLang("zh")).toBe("zh");
    expect(normalizeShiftHandoverLang("en")).toBe("en");
    expect(normalizeShiftHandoverLang("ja")).toBe("zh");
  });

  it("scrubs secrets via RuntimeSecretScrubber while preserving numeric token counts", () => {
    const rawNote = [
      "Upstream failed with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig789",
      "Also saw sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 and password=SuperSecretPass99!",
      "Diagnostic stats: tokens=512, token_count=42",
    ].join("\n");

    const scrubbedNote = sanitizeShiftHandoverNote(rawNote);
    expect(scrubbedNote).not.toBeNull();
    expect(scrubbedNote).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(scrubbedNote).not.toContain("sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    expect(scrubbedNote).not.toContain("SuperSecretPass99!");
    expect(scrubbedNote).toContain("tokens=512");
    expect(scrubbedNote).toContain("token_count=42");
    expect(scrubbedNote).toContain("\n");

    const inline = sanitizeShiftHandoverInline(
      "git push failed: https://ops:ghp_1234567890abcdefghijklmnopQRSTUV@github.com/org/repo.git",
    );
    expect(inline).toBeDefined();
    expect(inline).not.toContain("ghp_1234567890abcdefghijklmnopQRSTUV");
  });

  it("produces deterministic canonical JSON and tamper-evident SHA-256 integrity digests", () => {
    const a = canonicalJson({ b: 2, a: { y: -0, x: undefined, z: "ok" } });
    const b = canonicalJson({ a: { z: "ok", y: 0 }, b: 2 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"y":0,"z":"ok"},"b":2}');

    const basePayload: ShiftHandoverIntegrityPayload = {
      generatedAt: NOW.toISOString(),
      windowHours: 12,
      generatedBy: "sre-lead",
      killSwitchActive: false,
      killSwitchSummary: null,
      activeSessions: [],
      pendingApprovals: [],
      unresolvedFailures: [],
      recentTriggers: [],
      checklist: [],
      outgoingNote: "Normal shift",
      degradedSections: [],
    };
    const hash1 = computeShiftHandoverIntegritySha256(basePayload);
    const hash2 = computeShiftHandoverIntegritySha256({
      degradedSections: [],
      outgoingNote: "Normal shift",
      checklist: [],
      recentTriggers: [],
      unresolvedFailures: [],
      pendingApprovals: [],
      activeSessions: [],
      killSwitchSummary: null,
      killSwitchActive: false,
      generatedBy: "sre-lead",
      windowHours: 12,
      generatedAt: NOW.toISOString(),
    });
    const hashTampered = computeShiftHandoverIntegritySha256({
      ...basePayload,
      outgoingNote: "Normal shift!",
    });

    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hashTampered).not.toBe(hash1);
  });
});

describe("ShiftHandoverService.generate", () => {
  it("aggregates all operational telemetry sections, scrubs secrets, computes integritySha256, and renders zh/en Markdown", async () => {
    const executedSqls: string[] = [];
    const ds = makeMockDataSource((sql, params) => {
      executedSqls.push(sql);

      if (sql.includes("succeededExecutions")) {
        expect(params).toHaveLength(1);
        expect(params?.[0]).toBeInstanceOf(Date);
        return [
          {
            succeededExecutions: 42,
            failedExecutions: 3,
            succeededSessions: 11,
            failedSessions: 1,
          },
        ];
      }

      if (sql.includes('FROM "runtime_kill_switches"')) {
        expect(params).toEqual([SHIFT_HANDOVER_MAX_ITEMS]);
        return [
          {
            scope: "global",
            scopeId: "",
            reason: "Redis outage; token=sk-live-secret99999999999999999999",
            by: "oncall-admin",
            updatedAt: new Date("2026-12-26T19:30:00.000Z"),
          },
          {
            scope: "project",
            scopeId: "proj-payments",
            reason: "DB lock storm",
            by: "oncall-admin",
            updatedAt: new Date("2026-12-26T19:20:00.000Z"),
          },
        ];
      }

      if (sql.includes('FROM "agent_sessions" s')) {
        expect(params).toEqual([SHIFT_HANDOVER_MAX_ITEMS]);
        return [
          {
            sessionId: SESSION_1,
            title: "Production node drain check",
            kind: "employee_run",
            status: "waiting_input",
            employeeName: "SRE巡检值守员",
            updatedAt: new Date("2026-12-26T19:50:00.000Z"),
          },
          {
            sessionId: SESSION_2,
            title: null,
            kind: "incident",
            status: "running",
            employeeName: null,
            updatedAt: new Date("2026-12-26T19:55:00.000Z"),
          },
        ];
      }

      if (sql.includes('FROM "agent_approvals" a')) {
        expect(params?.[0]).toEqual(NOW);
        expect(params?.[1]).toBe(SHIFT_HANDOVER_MAX_ITEMS);
        return [
          {
            approvalId: `apr-${SESSION_1}-abcdef0123456789`,
            toolName: "task.trigger",
            sessionId: SESSION_1,
            reason:
              "Needs dual approval; Authorization: Bearer secret_bearer_token_value_123456",
            requiredApprovers: 2,
            cosignStatus: "pending_second",
            createdAt: new Date("2026-12-26T19:15:00.000Z"),
          },
        ];
      }

      if (
        sql.includes('FROM "task_executions" e') &&
        sql.includes("ROW_NUMBER")
      ) {
        expect(sql).toContain('e."synthetic" = false');
        expect(params?.[1]).toBe(SHIFT_HANDOVER_MAX_ITEMS);
        return [
          {
            taskId: TASK_1,
            taskName: "Nightly DB Backup",
            executionId: EXEC_1,
            exitCode: 137,
            failedAt: new Date("2026-12-26T19:40:00.000Z"),
            errorText:
              "OOMKilled connecting to postgres://admin:TopSecretDbPwd88!@db.internal:5432/prod (tokens=128)",
          },
          {
            taskId: TASK_2,
            taskName: "Cache Warmup",
            executionId: EXEC_2,
            exitCode: null,
            failedAt: new Date("2026-12-26T18:10:00.000Z"),
            errorText: "timeout",
          },
        ];
      }

      if (sql.includes('FROM "agent_inbound_trigger_deliveries" d')) {
        expect(params?.[1]).toBe(SHIFT_HANDOVER_MAX_ITEMS);
        return [
          {
            triggerId: TRIGGER_1,
            name: "Alertmanager Critical Hook",
            recentCount: 14,
            failedCount: 3,
          },
          {
            triggerId: TRIGGER_2,
            name: "GitHub Release Webhook",
            recentCount: 5,
            failedCount: 0,
          },
        ];
      }

      return [];
    });

    const service = new ShiftHandoverService(ds);
    const dossier = await service.generate(
      {
        windowHours: 12,
        outgoingNote:
          "Handing over incident INC-402.\nDo not expose api_key=sk-ant-api03-SECRETTOKEN1234567890!",
        lang: "zh",
        includeCompletedSummary: true,
      },
      ADMIN_USER,
      NOW,
    );

    expect(executedSqls).toHaveLength(6);
    expect(dossier.generatedAt).toBe(NOW.toISOString());
    expect(dossier.windowHours).toBe(12);
    expect(dossier.generatedBy).toBe("sre-lead");
    expect(dossier.degradedSections).toEqual([]);

    // Kill switch
    expect(dossier.killSwitchActive).toBe(true);
    expect(dossier.killSwitchSummary).toContain("全局停机闸已拉闸");
    expect(dossier.killSwitchSummary).toContain("1 个项目级停机闸生效");
    expect(dossier.killSwitchSummary).not.toContain("sk-live-secret999999");

    // Active sessions
    expect(dossier.activeSessions).toHaveLength(2);
    expect(dossier.activeSessions[0]).toEqual({
      sessionId: SESSION_1,
      title: "Production node drain check",
      status: "waiting_input",
      employeeName: "SRE巡检值守员",
      updatedAt: "2026-12-26T19:50:00.000Z",
    });
    expect(dossier.activeSessions[1].employeeName).toBeUndefined();
    expect(dossier.activeSessions[1].title).toBe(
      `[incident] ${SESSION_2.slice(0, 8)}`,
    );

    // Pending approvals
    expect(dossier.pendingApprovals).toHaveLength(1);
    expect(dossier.pendingApprovals[0].waitingMinutes).toBe(45);
    expect(dossier.pendingApprovals[0].riskHint).toContain("[cosign:2]");
    expect(dossier.pendingApprovals[0].riskHint).not.toContain(
      "secret_bearer_token_value_123456",
    );

    // Unresolved failures
    expect(dossier.unresolvedFailures).toHaveLength(2);
    expect(dossier.unresolvedFailures[0].exitCode).toBe(137);
    expect(dossier.unresolvedFailures[0].errorPreview).not.toContain(
      "TopSecretDbPwd88!",
    );
    expect(dossier.unresolvedFailures[0].errorPreview).toContain("tokens=128");
    expect(dossier.unresolvedFailures[1].exitCode).toBeUndefined();

    // Recent triggers
    expect(dossier.recentTriggers).toEqual([
      {
        triggerId: TRIGGER_1,
        name: "Alertmanager Critical Hook",
        recentCount: 14,
        failedCount: 3,
      },
      {
        triggerId: TRIGGER_2,
        name: "GitHub Release Webhook",
        recentCount: 5,
        failedCount: 0,
      },
    ]);

    // Completed summary (included because includeCompletedSummary: true)
    expect(dossier.completedSummary).toEqual({
      succeededExecutions: 42,
      failedExecutions: 3,
      succeededSessions: 11,
      failedSessions: 1,
    });

    // Outgoing note scrubbed
    expect(dossier.outgoingNote).toContain("Handing over incident INC-402.");
    expect(dossier.outgoingNote).not.toContain(
      "sk-ant-api03-SECRETTOKEN1234567890",
    );

    // Checklist severity ordering (critical first, info last)
    expect(dossier.checklist[0].id).toBe("kill-switch-active");
    expect(dossier.checklist[0].severity).toBe("critical");
    const ids = dossier.checklist.map((item) => item.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "kill-switch-active",
        "pending-approvals-review",
        "unresolved-task-failures",
        "active-sessions-handoff",
        "inbound-trigger-failures",
        "outgoing-note-review",
      ]),
    );
    expect(ids).not.toContain("all-clear-steady-state");

    // Integrity SHA-256 verifiable & embedded in Markdown
    const { integritySha256, markdown, ...rest } = dossier;
    expect(integritySha256).toBe(computeShiftHandoverIntegritySha256(rest));
    expect(markdown).toContain(integritySha256);
    expect(markdown).toContain("企业自动化运维值班交接单");
    expect(markdown).toContain("窗口内已完成作业概况");
    expect(markdown).not.toContain("TopSecretDbPwd88!");
    expect(markdown).not.toContain("sk-ant-api03-SECRETTOKEN1234567890");
    expect(markdown).not.toContain("secret_bearer_token_value_123456");

    // English rendering omits completed summary when includeCompletedSummary is false
    const enDossier = await service.generate(
      { windowHours: 6, lang: "en", includeCompletedSummary: false },
      ADMIN_USER,
      NOW,
    );
    expect(enDossier.completedSummary).toBeUndefined();
    expect(enDossier.markdown).toContain(
      "Enterprise Automation Ops Shift Handover Dossier (Last 6h)",
    );
    expect(enDossier.markdown).not.toContain("Window Completed Summary");
    expect(enDossier.markdown).toContain(enDossier.integritySha256);
  });

  it("enforces max 20 items cap even if DB returns excess rows and renders steady-state all-clear item when empty", async () => {
    const excessSessions = Array.from({ length: 25 }, (_, i) => ({
      sessionId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      title: `Session #${i}`,
      kind: "ops_watch",
      status: "running",
      employeeName: null,
      updatedAt: NOW,
    }));

    const capDs = makeMockDataSource((sql) => {
      if (sql.includes('FROM "agent_sessions" s')) return excessSessions;
      return [];
    });
    const capService = new ShiftHandoverService(capDs);
    const capped = await capService.generate({}, ADMIN_USER, NOW);
    expect(capped.activeSessions).toHaveLength(SHIFT_HANDOVER_MAX_ITEMS);

    const emptyDs = makeMockDataSource(() => []);
    const emptyService = new ShiftHandoverService(emptyDs);
    const calm = await emptyService.generate({ lang: "en" }, ADMIN_USER, NOW);
    expect(calm.killSwitchActive).toBe(false);
    expect(calm.killSwitchSummary).toBeNull();
    expect(calm.outgoingNote).toBeNull();
    expect(calm.checklist).toHaveLength(1);
    expect(calm.checklist[0].id).toBe("all-clear-steady-state");
    expect(calm.checklist[0].severity).toBe("info");
    expect(calm.markdown).toContain("Inactive (Normal)");
  });

  it("degrades fail-open per section via Promise.allSettled and scrubs DB secrets from warning logs", async () => {
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    try {
      const ds = makeMockDataSource((sql) => {
        if (sql.includes('FROM "runtime_kill_switches"')) {
          throw new Error(
            "connection failed: postgres://root:SuperSecretPgPass123!@10.0.0.5:5432/acf",
          );
        }
        if (sql.includes('FROM "agent_inbound_trigger_deliveries"')) {
          throw new Error(
            'relation "agent_inbound_trigger_deliveries" does not exist',
          );
        }
        return [];
      });

      const service = new ShiftHandoverService(ds);
      const dossier = await service.generate(
        { windowHours: 12 },
        "ops-bot",
        NOW,
      );

      expect(dossier.killSwitchActive).toBe(false);
      expect(dossier.recentTriggers).toEqual([]);
      expect(dossier.degradedSections).toEqual([
        "kill_switch",
        "recent_triggers",
      ]);
      expect(
        dossier.checklist.some((c) => c.id === "degraded-telemetry-sections"),
      ).toBe(true);
      expect(dossier.markdown).toContain("kill_switch, recent_triggers");
      expect(dossier.integritySha256).toMatch(/^[a-f0-9]{64}$/);

      // Ensure warning logs never leak DB credentials
      const loggedMessages = warnSpy.mock.calls.map((args) => String(args[0]));
      expect(loggedMessages.length).toBeGreaterThanOrEqual(2);
      for (const msg of loggedMessages) {
        expect(msg).not.toContain("SuperSecretPgPass123!");
      }
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe("ShiftHandoverModule DI & Controller RBAC/Guard invariants", () => {
  it("boots standalone with only DataSource, enforces JwtAuthGuard + ADMIN role, and forbids @WriteGuard", async () => {
    const ds = makeMockDataSource(() => []);

    @Global()
    @Module({
      providers: [{ provide: getDataSourceToken(), useValue: ds }],
      exports: [getDataSourceToken()],
    })
    class FakeTypeOrmModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [FakeTypeOrmModule, ShiftHandoverModule],
    }).compile();

    const controller = moduleRef.get(ShiftHandoverController);
    const reflector = new Reflector();

    const classRoles = reflector.get<UserRole[]>(
      ROLES_KEY,
      ShiftHandoverController,
    );
    expect(classRoles).toEqual([UserRole.ADMIN]);

    const classGuards = reflector.get<unknown[]>(
      GUARDS_METADATA,
      ShiftHandoverController,
    );
    expect(classGuards).toContain(JwtAuthGuard);

    // Must NEVER coexist with @WriteGuard (mutual exclusion with @Roles(ADMIN))
    const classWriteGuard = reflector.get<unknown>(
      WRITE_GUARD_KEY,
      ShiftHandoverController,
    );
    const methodWriteGuard = reflector.get<unknown>(
      WRITE_GUARD_KEY,
      ShiftHandoverController.prototype.generate,
    );
    expect(classWriteGuard).toBeUndefined();
    expect(methodWriteGuard).toBeUndefined();

    const dossier = await controller.generate({}, ADMIN_USER);
    expect(dossier.windowHours).toBe(12);
    expect(dossier.generatedBy).toBe("sre-lead");
    expect(dossier.degradedSections).toEqual([]);
    expect(dossier.integritySha256).toMatch(/^[a-f0-9]{64}$/);

    await moduleRef.close();
  });
});
