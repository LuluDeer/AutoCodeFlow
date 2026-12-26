import "reflect-metadata";
import { ForbiddenException } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import type { DataSource, QueryRunner } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddCrystallizeSourceSession1790000000401 } from "../../../../migrations/1790000000401-AddCrystallizeSourceSession";
import { PersonalAutomationsError } from "../../../personal-automations/personal-automations.errors";
import { isValidCron5Field } from "../../../personal-automations/personal-automation-schedule.cron";
import { validateFrontMatter } from "../../../sop/sop-frontmatter";
import { UserRole } from "../../../users/entities/user.entity";
import { SessionCrystallizeController } from "../session-crystallize.controller";
import { extractSessionCrystallize } from "../session-crystallize.extractor";
import { SessionCrystallizeService } from "../session-crystallize.service";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const EMPLOYEE_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 42,
    username: "alice",
    email: "alice@example.test",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

describe("W46-5 SessionCrystallize", () => {
  describe("extractSessionCrystallize (pure extractor)", () => {
    it("distills parameterized prompt, paramsSchema, detectedTools, SOP draft and disabled automation preview", () => {
      const result = extractSessionCrystallize({
        sessionId: SESSION_ID,
        kind: "employee_chat",
        title: "order-service 生产环境日报巡检",
        summary: "已核查 order-service 在生产环境最近24小时的执行与告警状态。",
        contextJson: { employeeId: EMPLOYEE_ID },
        steps: [
          {
            seq: 1,
            role: "user",
            content:
              "帮我排查生产环境 order-service 在 2026-12-26 的异常执行记录，以后每天 8:30 定期汇总发给我",
          },
          {
            seq: 2,
            role: "assistant",
            content: "已检查 list_executions 并通过 notify.send 发送巡检汇总。",
          },
        ],
        toolCalls: [
          {
            toolName: "list_executions",
            tier: "read",
            argsJson: {
              serviceName: "order-service",
              env: "生产环境",
              apiKey: "sk-live-secret1234567890",
            },
            status: "ok",
          },
          {
            toolName: "notify.send",
            tier: "write",
            argsJson: { title: "巡检摘要", body: "order-service 正常" },
            status: "ok",
          },
        ],
      });

      expect(result.suggestedTitle).toContain("order-service");
      expect(result.suggestedTriggerType).toBe("schedule");
      expect(result.suggestedCron).toBe("30 8 * * *");
      expect(isValidCron5Field(result.suggestedCron)).toBe(true);

      const paramNames = result.paramsSchema.map((p) => p.name);
      expect(paramNames).toEqual(
        expect.arrayContaining(["target_date", "env", "service_name"]),
      );
      expect(result.promptTemplate).toContain("{{target_date}}");
      expect(result.promptTemplate).toContain("{{env}}");
      expect(result.promptTemplate).toContain("{{service_name}}");
      expect(result.promptTemplate).not.toContain("sk-live-secret");

      expect(result.detectedTools).toHaveLength(2);
      expect(result.detectedTools[0]).toMatchObject({
        toolName: "list_executions",
        tier: "read",
        capabilityKey: null,
        callCount: 1,
        okCount: 1,
      });
      expect(result.detectedTools[0].sampleArgs?.apiKey).toBe("[REDACTED]");
      expect(result.detectedTools[1]).toMatchObject({
        toolName: "notify.send",
        tier: "write",
        capabilityKey: "notify.send",
        callCount: 1,
        okCount: 1,
      });

      // SOP草稿校验
      expect(result.sopDraftPreview.status).toBe("draft");
      expect(result.sopDraftPreview.sourceSessionId).toBe(SESSION_ID);
      expect(result.sopDraftPreview.bodyMarkdown).toContain("## 目标");
      expect(result.sopDraftPreview.bodyMarkdown).toContain("## 参数清单");
      expect(result.sopDraftPreview.bodyMarkdown).toContain("## 步骤清单");
      expect(result.sopDraftPreview.bodyMarkdown).toContain(
        "## 允许工具与能力清单",
      );
      expect(result.sopDraftPreview.bodyMarkdown).toContain("## 验收标准");
      expect(() =>
        validateFrontMatter(result.sopDraftPreview.frontMatterJson, {
          strict: false,
        }),
      ).not.toThrow();

      // 个人自动化规则预览默认禁用并绑定数字员工
      expect(result.automationPreview.enabled).toBe(false);
      expect(result.automationPreview.sourceSessionId).toBe(SESSION_ID);
      expect(result.automationPreview.actionType).toBe("run_employee");
      expect(result.automationPreview.actionConfig.employeeId).toBe(
        EMPLOYEE_ID,
      );
      expect(result.automationPreview.triggerType).toBe("schedule");
      expect(result.automationPreview.triggerConfig.cron).toBe("30 8 * * *");
    });

    it("falls back to notify action and webhook trigger when session has no employeeId", () => {
      const result = extractSessionCrystallize({
        sessionId: SESSION_ID,
        kind: "chat",
        title: "告警回调触发排查",
        summary: null,
        contextJson: null,
        steps: [
          {
            seq: 1,
            role: "user",
            content: "收到 webhook 事件推送时自动排查 executor-03 状态",
          },
        ],
        toolCalls: [],
      });

      expect(result.suggestedTriggerType).toBe("webhook");
      expect(isValidCron5Field(result.suggestedCron)).toBe(true);
      expect(result.automationPreview.actionType).toBe("notify");
      expect(result.automationPreview.enabled).toBe(false);
      expect(result.paramsSchema.map((p) => p.name)).toContain("executor_name");
    });
  });

  describe("SessionCrystallizeService", () => {
    function buildHarness(options?: {
      session?: Record<string, unknown> | null;
      automationCount?: number;
      slugConflictOnce?: boolean;
    }) {
      const calls: Array<{ sql: string; params: unknown[] }> = [];
      let sopInsertAttempts = 0;

      const session =
        options && "session" in options
          ? options.session
          : {
              id: SESSION_ID,
              kind: "employee_chat",
              status: "completed",
              title: "billing-api 巡检",
              summary: "巡检完成",
              createdBy: "user:alice",
              assignedToUserId: 99,
              contextJson: { employeeId: EMPLOYEE_ID },
            };

      const dataSource = {
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          calls.push({ sql, params });
          if (sql.includes('FROM "agent_sessions"')) {
            return session ? [session] : [];
          }
          if (sql.includes('FROM "agent_steps"')) {
            return [
              {
                seq: 1,
                role: "user",
                content: "请每天 9:00 检查 prod 环境 billing-api 运行状态",
              },
            ];
          }
          if (sql.includes('FROM "agent_tool_calls"')) {
            return [
              {
                toolName: "list_executions",
                tier: "read",
                argsJson: { serviceName: "billing-api", env: "prod" },
                status: "ok",
              },
            ];
          }
          if (sql.includes('FROM "personal_automations"')) {
            return [{ cnt: options?.automationCount ?? 0 }];
          }
          if (sql.includes('INSERT INTO "sops"')) {
            sopInsertAttempts += 1;
            if (options?.slugConflictOnce && sopInsertAttempts === 1) {
              const err = new Error("duplicate key") as Error & {
                code: string;
              };
              err.code = "23505";
              throw err;
            }
            return [];
          }
          if (sql.includes('INSERT INTO "personal_automations"')) {
            return [];
          }
          return [];
        }),
      } as unknown as DataSource;

      const audit = { log: jest.fn(async () => undefined) };
      const service = new SessionCrystallizeService(
        dataSource,
        audit as unknown as never,
      );
      return { service, calls, audit };
    }

    it("returns 404 AGENT_SESSION_NOT_FOUND for non-owner and read-only assignee", async () => {
      const { service } = buildHarness();
      const stranger = makeUser({ id: 77, username: "bob" });
      const assignee = makeUser({ id: 99, username: "carol" });

      await expect(
        service.crystallize(SESSION_ID, { dryRun: true }, stranger),
      ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

      await expect(
        service.crystallize(SESSION_ID, { dryRun: true }, assignee),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
        status: 404,
      });
    });

    it("allows ADMIN on another user's session and executes zero writes on dryRun=true", async () => {
      const { service, calls, audit } = buildHarness();
      const admin = makeUser({
        id: 1,
        username: "root",
        role: UserRole.ADMIN,
      });

      const res = await service.crystallize(
        SESSION_ID,
        { dryRun: true },
        admin,
      );

      expect(res.dryRun).toBe(true);
      expect(res.created).toBeNull();
      expect(res.sopDraftPreview.status).toBe("draft");
      expect(res.automationPreview.enabled).toBe(false);
      expect(calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(false);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("rejects regular USER persisting sop_draft (dryRun=false or omitted) with 403 and zero writes", async () => {
      const { service, calls, audit } = buildHarness();
      const owner = makeUser({ role: UserRole.USER });

      let caught: unknown = null;
      try {
        await service.crystallize(
          SESSION_ID,
          { target: "sop_draft", dryRun: false, slug: "billing-check" },
          owner,
          { ip: "127.0.0.1" },
        );
      } catch (err: unknown) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ForbiddenException);
      expect((caught as ForbiddenException).getStatus()).toBe(403);
      expect((caught as ForbiddenException).message).toContain("管理员");
      expect((caught as ForbiddenException).message).toContain(
        "Only administrators",
      );

      await expect(
        service.crystallize(SESSION_ID, { target: "sop_draft" }, owner),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(false);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("allows regular USER to preview sop_draft with dryRun=true without writing to DB", async () => {
      const { service, calls, audit } = buildHarness();
      const owner = makeUser({ role: UserRole.USER });

      const res = await service.crystallize(
        SESSION_ID,
        { target: "sop_draft", dryRun: true },
        owner,
      );

      expect(res.dryRun).toBe(true);
      expect(res.target).toBe("sop_draft");
      expect(res.created).toBeNull();
      expect(res.sopDraftPreview.status).toBe("draft");
      expect(res.sopDraftPreview.sourceSessionId).toBe(SESSION_ID);
      expect(calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(false);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("allows ADMIN to persist draft SOP with source_session_id & params_schema and retries slug collision", async () => {
      const { service, calls, audit } = buildHarness({
        slugConflictOnce: true,
      });
      const admin = makeUser({
        id: 1,
        username: "root",
        role: UserRole.ADMIN,
      });

      const res = await service.crystallize(
        SESSION_ID,
        { target: "sop_draft", dryRun: false, slug: "billing-check" },
        admin,
        { ip: "127.0.0.1" },
      );

      expect(res.dryRun).toBe(false);
      expect(res.created).toMatchObject({
        target: "sop_draft",
        slug: "billing-check-2",
        status: "draft",
        sourceSessionId: SESSION_ID,
      });

      const inserts = calls.filter((c) => c.sql.includes('INSERT INTO "sops"'));
      expect(inserts).toHaveLength(2);
      const winner = inserts[1];
      expect(winner.sql).toContain("NULL, 'draft'");
      expect(winner.sql).toContain('"source_session_id"');
      expect(winner.sql).toContain('"params_schema"');
      expect(winner.params[1]).toBe("billing-check-2");
      expect(winner.params[5]).toBe("user:1");
      expect(winner.params[6]).toBe(SESSION_ID);
      expect(JSON.parse(String(winner.params[7]))).toEqual(res.paramsSchema);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "agent.session.crystallize_sop_draft",
          resource: "sop",
          userId: 1,
        }),
      );
    });

    it("persists disabled personal_automation with source_session_id and enforces cron + quota", async () => {
      const { service, calls, audit } = buildHarness();
      const owner = makeUser();

      const res = await service.crystallize(
        SESSION_ID,
        {
          target: "personal_automation",
          dryRun: false,
          cron: "0 9 * * 1-5",
        },
        owner,
      );

      expect(res.created).toMatchObject({
        target: "personal_automation",
        status: "disabled",
        enabled: false,
        sourceSessionId: SESSION_ID,
      });

      const insert = calls.find((c) =>
        c.sql.includes('INSERT INTO "personal_automations"'),
      );
      expect(insert).toBeDefined();
      expect(insert!.sql).toContain("NULL, NULL, false");
      expect(insert!.sql).toContain('"source_session_id"');
      expect(insert!.params[3]).toBe("42");
      expect(insert!.params[8]).toBe(SESSION_ID);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "agent.session.crystallize_personal_automation",
          resource: "personal_automation",
          userId: 42,
        }),
      );

      // 非法 cron 拒绝
      await expect(
        service.crystallize(
          SESSION_ID,
          { target: "personal_automation", dryRun: false, cron: "not-a-cron" },
          owner,
        ),
      ).rejects.toBeInstanceOf(PersonalAutomationsError);

      // 超过 50 条配额拒绝
      const overQuota = buildHarness({ automationCount: 50 });
      await expect(
        overQuota.service.crystallize(
          SESSION_ID,
          { target: "personal_automation", dryRun: false },
          owner,
        ),
      ).rejects.toMatchObject({
        errorCode: "PERSONAL_AUTOMATION_LIMIT_EXCEEDED",
      });
    });
  });

  describe("Controller & Migration invariants", () => {
    it("declares @WriteGuard('agent-session', { scope: 'authenticated' }) without @Roles", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, SessionCrystallizeController),
      ).toBe("agent/sessions");
      expect(
        Reflect.getMetadata(ROLES_KEY, SessionCrystallizeController),
      ).toBeUndefined();
      const method = SessionCrystallizeController.prototype.crystallize;
      expect(Reflect.getMetadata(ROLES_KEY, method)).toBeUndefined();
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, method)).toEqual({
        resource: "agent-session",
        scope: "authenticated",
      });
    });

    it("migration 1790000000401 runs idempotent up and down DDL", async () => {
      const migration = new AddCrystallizeSourceSession1790000000401();
      expect(migration.name).toBe("AddCrystallizeSourceSession1790000000401");
      const executed: string[] = [];
      const runner = {
        query: jest.fn(async (sql: string) => {
          executed.push(sql);
        }),
      } as unknown as QueryRunner;

      await migration.up(runner);
      await migration.down(runner);

      const upSql = executed.slice(0, 5).join("\n");
      const downSql = executed.slice(5).join("\n");
      expect(upSql).toContain('ALTER TABLE "sops"');
      expect(upSql).toContain(
        'ADD COLUMN IF NOT EXISTS "source_session_id" uuid NULL',
      );
      expect(upSql).toContain(
        'ADD COLUMN IF NOT EXISTS "params_schema" jsonb NULL DEFAULT',
      );
      expect(upSql).toContain('ALTER TABLE "personal_automations"');
      expect(downSql).toContain('DROP COLUMN IF EXISTS "source_session_id"');
      expect(downSql).toContain('DROP COLUMN IF EXISTS "params_schema"');
    });
  });
});
