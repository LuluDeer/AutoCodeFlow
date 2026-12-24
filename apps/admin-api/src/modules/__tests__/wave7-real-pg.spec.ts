/**
 * Wave 7 (R45) 切片真 PG 进程内业务断言（验收级别：第 3 级 真实 PG + 生产 Service 直装）。
 *
 * 专属库 `autoflow_r45_pg`（127.0.0.1:5432，全量迁移已应用）；严禁触碰
 * autoflow / autoflow_test / autoflow_r40 库。
 *
 * 直接实例化 10 个生产 Service + 真 TypeORM Repository + 真 DataSource，
 * 所有断言均回查真实表行与计数，不使用内存替身。
 *
 * 运行（显式开 PG 门控）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r45_pg \
 *     npm test -- src/modules/__tests__/wave7-real-pg.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 *
 * 所有写入带随机后缀；结束后按 FK 反序清理所建行（不 TRUNCATE 公共表）。
 */
import "reflect-metadata";
import { config } from "dotenv";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse as parseEnv } from "dotenv";

config({ path: "/Users/zou/project/AutoCodeFlow/.env" });
// 单测 setupFiles（test/setup-env-file.ts）预置了占位 DB_PASSWORD，
// 真 PG 模式需要从根目录 .env 读取本机密码，仅在显式 DB_HOST 时覆盖。
if (process.env.DB_HOST) {
  const rootEnv = parseEnv(
    readFileSync("/Users/zou/project/AutoCodeFlow/.env", "utf8"),
  );
  if (rootEnv.DB_PASSWORD) process.env.DB_PASSWORD = rootEnv.DB_PASSWORD;
}

jest.setTimeout(120_000);

import { DataSource, type Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { User, UserRole } from "../../modules/users/entities/user.entity";
import { Project } from "../../modules/project/project.entity";

import { Announcement } from "../../modules/announcements/entities/announcement.entity";
import { AnnouncementRead } from "../../modules/announcements/entities/announcement-read.entity";
import { AnnouncementsService } from "../../modules/announcements/announcements.service";

import { KbSource } from "../../modules/knowledge-base/ingest/entities/kb-source.entity";
import { KbSourceSchedule } from "../../modules/knowledge-base/ingest/schedules/entities/kb-source-schedule.entity";
import { KbSourceScheduleRun } from "../../modules/knowledge-base/ingest/schedules/entities/kb-source-schedule-run.entity";
import { KbIngestScheduleService } from "../../modules/knowledge-base/ingest/schedules/kb-ingest-schedule.service";
import { KbIngestService } from "../../modules/knowledge-base/ingest/kb-ingest.service";

import { GuardrailPolicy } from "../../modules/guardrails/entities/guardrail-policy.entity";
import { GuardrailHit } from "../../modules/guardrails/entities/guardrail-hit.entity";
import { GuardrailsService } from "../../modules/guardrails/guardrails.service";

import { EvalDataset } from "../../modules/agent-evals/entities/eval-dataset.entity";
import { EvalCase } from "../../modules/agent-evals/entities/eval-case.entity";
import { EvalRun } from "../../modules/agent-evals/entities/eval-run.entity";
import { EvalCaseResult } from "../../modules/agent-evals/entities/eval-case-result.entity";
import { AgentEvalsService } from "../../modules/agent-evals/agent-evals.service";

import { OncallSchedule } from "../../modules/oncall/entities/oncall-schedule.entity";
import { OncallOverride } from "../../modules/oncall/entities/oncall-override.entity";
import { ShiftSwap } from "../../modules/shift-swap/entities/shift-swap.entity";
import { ShiftSwapService } from "../../modules/shift-swap/shift-swap.service";

import { UserFeedback } from "../../modules/user-feedback/entities/user-feedback.entity";
import { UserFeedbackVote } from "../../modules/user-feedback/entities/user-feedback-vote.entity";
import { UserFeedbackService } from "../../modules/user-feedback/user-feedback.service";

import { KbDoc } from "../../modules/knowledge-base/entities/kb-doc.entity";
import { KbComment } from "../../modules/kb-comments/entities/kb-comment.entity";
import { KbCommentsService } from "../../modules/kb-comments/kb-comments.service";

import { ServiceRequestTemplate } from "../../modules/service-requests/entities/service-request-template.entity";
import { ServiceRequest } from "../../modules/service-requests/entities/service-request.entity";
import { ServiceRequestEvent } from "../../modules/service-requests/entities/service-request-event.entity";
import { ServiceRequestsService } from "../../modules/service-requests/service-requests.service";

import { ComplianceCheckTemplate } from "../../modules/compliance-checks/entities/compliance-check-template.entity";
import { ComplianceCheckRun } from "../../modules/compliance-checks/entities/compliance-check-run.entity";
import { ComplianceCheckResult } from "../../modules/compliance-checks/entities/compliance-check-result.entity";
import { ComplianceChecksService } from "../../modules/compliance-checks/compliance-checks.service";

import { PersonalAutomation } from "../../modules/personal-automations/entities/personal-automation.entity";
import { PersonalAutomationRun } from "../../modules/personal-automations/entities/personal-automation-run.entity";
import { PersonalAutomationsService } from "../../modules/personal-automations/personal-automations.service";

const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
const uid = (tag: string) => `r45-${tag}-${suffix}`;

const describeWithPg =
  process.env.DB_HOST === "127.0.0.1" ? describe : describe.skip;

describeWithPg("Wave7 真 PG 进程内业务断言", () => {
  let dataSource: DataSource;
  let admin: AuthUser;
  let member: AuthUser;
  let outsider: AuthUser;
  let scheduleId: string;
  let kbSourceId: string;
  let kbDocId: string;

  const cleanup = {
    userIds: [] as number[],
    projectIds: [] as string[],
    kbSourceIds: [] as string[],
    kbDocIds: [] as string[],
    oncallScheduleIds: [] as string[],
  };

  const listAnnQuery = { page: 1, pageSize: 50 };

  const sql = (query: string, params?: unknown[]) =>
    dataSource.query(query, params ?? []);

  const count = async (table: string, where: string, params: unknown[]) => {
    const rows = await sql(
      `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
      params,
    );
    return Number(rows[0].n);
  };

  const makeUser = (
    id: number,
    username: string,
    role: UserRole,
  ): AuthUser => ({
    id,
    username,
    email: `${username}@example.com`,
    role,
    isActive: true,
  });

  const repo = <T>(entity: new () => T): Repository<T> =>
    dataSource.getRepository(entity);

  beforeAll(async () => {
    if (!process.env.DB_HOST) return;
    // 防误连生产库：仅允许显式配置的专属库。
    const database = process.env.DB_DATABASE;
    if (!database || !database.startsWith("autoflow_r45")) {
      throw new Error(
        `refuse to run real-PG suite against database=${String(database)}`,
      );
    }

    dataSource = new DataSource({
      type: "postgres",
      host: process.env.DB_HOST ?? "127.0.0.1",
      port: Number(process.env.DB_PORT ?? 5432),
      username: process.env.DB_USERNAME ?? "autoflow",
      password: process.env.DB_PASSWORD ?? "",
      database,
      entities: [
        User,
        Project,
        Announcement,
        AnnouncementRead,
        KbSource,
        KbSourceSchedule,
        KbSourceScheduleRun,
        GuardrailPolicy,
        GuardrailHit,
        EvalDataset,
        EvalCase,
        EvalRun,
        EvalCaseResult,
        OncallSchedule,
        OncallOverride,
        ShiftSwap,
        UserFeedback,
        UserFeedbackVote,
        KbDoc,
        KbComment,
        ServiceRequestTemplate,
        ServiceRequest,
        ServiceRequestEvent,
        ComplianceCheckTemplate,
        ComplianceCheckRun,
        ComplianceCheckResult,
        PersonalAutomation,
        PersonalAutomationRun,
      ],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();

    const insertUser = async (tag: string, role: UserRole) => {
      const rows = await sql(
        `INSERT INTO users (username, email, password, role, "isActive")
         VALUES ($1, $2, 'x', $3::user_role_enum, true) RETURNING id`,
        [uid(tag), `${uid(tag)}@example.com`, role],
      );
      const id = Number(rows[0].id);
      cleanup.userIds.push(id);
      return makeUser(id, uid(tag), role);
    };
    admin = await insertUser("admin", UserRole.ADMIN);
    member = await insertUser("member", UserRole.USER);
    outsider = await insertUser("outsider", UserRole.USER);

    const projRows = await sql(
      `INSERT INTO projects (name) VALUES ($1) RETURNING id`,
      [uid("proj")],
    );
    const projectId = String(projRows[0].id);
    cleanup.projectIds.push(projectId);

    const sourceRows = await sql(
      `INSERT INTO kb_sources (url, title, status, "createdByUserId")
       VALUES ($1, $2, 'pending', $3) RETURNING id`,
      [`https://example.invalid/${uid("src")}`, uid("src"), String(member.id)],
    );
    kbSourceId = String(sourceRows[0].id);
    cleanup.kbSourceIds.push(kbSourceId);

    const docRows = await sql(
      `INSERT INTO kb_docs (title, content, folder, visibility, "ownerUserId")
       VALUES ($1, $2, '', 'authenticated', $3) RETURNING id`,
      [uid("doc"), uid("doc-body"), admin.id],
    );
    kbDocId = String(docRows[0].id);
    cleanup.kbDocIds.push(kbDocId);

    const schedRows = await sql(
      `INSERT INTO oncall_schedules (name, "anchorAt")
       VALUES ($1, now()) RETURNING id`,
      [uid("oncall")],
    );
    scheduleId = String(schedRows[0].id);
    cleanup.oncallScheduleIds.push(scheduleId);
  });

  afterAll(async () => {
    if (!dataSource) return;
    try {
      // 每片按 FK 依赖顺序删除本测试所建行（不使用 TRUNCATE 公共表）。
      await sql(
        `DELETE FROM personal_automation_runs WHERE "ownerUserId" = $1`,
        [String(member.id)],
      );
      await sql(`DELETE FROM personal_automations WHERE "ownerUserId" = $1`, [
        String(member.id),
      ]);

      const ccRuns = await sql(
        `SELECT id FROM compliance_check_runs WHERE "startedByUserId" = $1`,
        [String(member.id)],
      );
      const ccRunIds = ccRuns.map((r: { id: string }) => r.id);
      if (ccRunIds.length) {
        await sql(
          `DELETE FROM compliance_check_results WHERE "runId" = ANY($1)`,
          [ccRunIds],
        );
      }
      await sql(
        `DELETE FROM compliance_check_runs WHERE "startedByUserId" = $1`,
        [String(member.id)],
      );
      await sql(`DELETE FROM compliance_check_templates WHERE name LIKE $1`, [
        uid("%"),
      ]);

      const srReqs = await sql(
        `SELECT id FROM service_requests WHERE "requesterUserId" = $1`,
        [String(member.id)],
      );
      const srIds = srReqs.map((r: { id: string }) => r.id);
      if (srIds.length) {
        await sql(
          `DELETE FROM service_request_events WHERE "requestId" = ANY($1)`,
          [srIds],
        );
      }
      await sql(`DELETE FROM service_requests WHERE "requesterUserId" = $1`, [
        String(member.id),
      ]);
      await sql(`DELETE FROM service_request_templates WHERE name LIKE $1`, [
        uid("%"),
      ]);

      await sql(`DELETE FROM kb_comments WHERE "docId" = ANY($1)`, [
        cleanup.kbDocIds,
      ]);
      await sql(`DELETE FROM kb_docs WHERE id = ANY($1)`, [cleanup.kbDocIds]);

      await sql(`DELETE FROM user_feedback_votes WHERE "userId" = ANY($1)`, [
        [String(member.id), String(outsider.id)],
      ]);
      await sql(`DELETE FROM user_feedback WHERE "createdByUserId" = $1`, [
        String(member.id),
      ]);

      const swaps = await sql(
        `SELECT id, "overrideId" FROM shift_swaps WHERE "requesterUserId" = $1`,
        [admin.id],
      );
      const overrideIds = swaps
        .map((r: { overrideId: string | null }) => r.overrideId)
        .filter(Boolean);
      if (overrideIds.length) {
        await sql(`DELETE FROM oncall_overrides WHERE id = ANY($1)`, [
          overrideIds,
        ]);
      }
      await sql(`DELETE FROM shift_swaps WHERE "requesterUserId" = $1`, [
        admin.id,
      ]);
      await sql(`DELETE FROM oncall_overrides WHERE "scheduleId" = ANY($1)`, [
        cleanup.oncallScheduleIds,
      ]);
      await sql(`DELETE FROM oncall_schedules WHERE id = ANY($1)`, [
        cleanup.oncallScheduleIds,
      ]);

      const evals = await sql(
        `SELECT id FROM eval_runs WHERE "createdByUserId" = $1`,
        [String(member.id)],
      );
      const evalRunIds = evals.map((r: { id: string }) => r.id);
      if (evalRunIds.length) {
        await sql(`DELETE FROM eval_case_results WHERE "runId" = ANY($1)`, [
          evalRunIds,
        ]);
      }
      await sql(`DELETE FROM eval_runs WHERE "createdByUserId" = $1`, [
        String(member.id),
      ]);
      const dsRows = await sql(
        `SELECT id FROM eval_datasets WHERE name LIKE $1`,
        [uid("%")],
      );
      const dsIds = dsRows.map((r: { id: string }) => r.id);
      if (dsIds.length) {
        await sql(`DELETE FROM eval_cases WHERE "datasetId" = ANY($1)`, [
          dsIds,
        ]);
      }
      await sql(`DELETE FROM eval_datasets WHERE name LIKE $1`, [uid("%")]);

      await sql(`DELETE FROM guardrail_hits WHERE "userId" = $1`, [
        String(admin.id),
      ]);
      await sql(`DELETE FROM guardrail_policies WHERE name LIKE $1`, [
        uid("%"),
      ]);

      const schedules = await sql(
        `SELECT id FROM kb_source_schedules WHERE "sourceId" = ANY($1)`,
        [cleanup.kbSourceIds],
      );
      const schedIds = schedules.map((r: { id: string }) => r.id);
      if (schedIds.length) {
        await sql(
          `DELETE FROM kb_source_schedule_runs WHERE "scheduleId" = ANY($1)`,
          [schedIds],
        );
      }
      await sql(`DELETE FROM kb_source_schedules WHERE "sourceId" = ANY($1)`, [
        cleanup.kbSourceIds,
      ]);
      await sql(`DELETE FROM kb_sources WHERE id = ANY($1)`, [
        cleanup.kbSourceIds,
      ]);

      await sql(`DELETE FROM announcement_reads WHERE "userId" = ANY($1)`, [
        [String(member.id), String(outsider.id)],
      ]);
      await sql(`DELETE FROM announcements WHERE "createdByUserId" = $1`, [
        String(admin.id),
      ]);

      await sql(`DELETE FROM project_members WHERE "userId" = $1`, [admin.id]);
      await sql(`DELETE FROM projects WHERE id = ANY($1)`, [
        cleanup.projectIds,
      ]);
      await sql(`DELETE FROM users WHERE id = ANY($1)`, [cleanup.userIds]);
    } finally {
      await dataSource.destroy();
    }
  });

  it("① announcements + ② kb-ingest-schedules + ③ guardrails：真 PG 条件写与幂等落库", async () => {
    // ── ① announcements ────────────────────────────────────────────────
    const annSvc = new AnnouncementsService(
      repo(Announcement),
      repo(AnnouncementRead),
    );
    const draft = await annSvc.create(admin, {
      title: uid("ann-title"),
      content: "真实 PG 公告正文",
      audienceType: "role",
      audienceRoles: [UserRole.USER],
    });
    expect(draft.status).toBe("draft");
    const draftRow = await sql(
      `SELECT status, "publishedAt" FROM announcements WHERE id = $1`,
      [draft.id],
    );
    expect(draftRow).toHaveLength(1);
    expect(draftRow[0].status).toBe("draft");
    expect(draftRow[0].publishedAt).toBeNull();

    // 草稿对目标受众不可见
    expect(
      (await annSvc.list(member, listAnnQuery)).items.find(
        (i) => i.id === draft.id,
      ),
    ).toBeUndefined();

    const published = await annSvc.publish(admin, draft.id);
    expect(published.status).toBe("published");
    const pubRow = await sql(
      `SELECT status, "publishedAt" FROM announcements WHERE id = $1`,
      [draft.id],
    );
    expect(pubRow[0].status).toBe("published");
    expect(pubRow[0].publishedAt).not.toBeNull();

    await annSvc.markRead(member, draft.id);
    const firstRead = await annSvc.markRead(member, draft.id);
    expect(firstRead.announcementId).toBe(draft.id);
    expect(
      await count(
        "announcement_reads",
        `"announcementId" = $1 AND "userId" = $2`,
        [draft.id, String(member.id)],
      ),
    ).toBe(1);

    // 非受众（admin 角色不在 audienceRoles=['user'] 中）列表不可见
    // 另建一条 role=admin 的公告，验证 member 看不到
    const adminOnly = await annSvc.create(admin, {
      title: uid("ann-admin"),
      content: "仅管理员可见",
      audienceType: "role",
      audienceRoles: [UserRole.ADMIN],
    });
    await annSvc.publish(admin, adminOnly.id);
    expect(
      (await annSvc.list(member, listAnnQuery)).items.find(
        (i) => i.id === adminOnly.id,
      ),
    ).toBeUndefined();
    expect(
      (await annSvc.list(admin, listAnnQuery)).items.find(
        (i) => i.id === adminOnly.id,
      ),
    ).toBeTruthy();
    await expect(annSvc.publish(admin, draft.id)).rejects.toMatchObject({
      errorCode: "ANNOUNCEMENT_INVALID_STATE",
      status: 409,
    });

    // ── ② kb-ingest-schedules ───────────────────────────────────────────
    // ingest.resyncById 通过 sources.findOne 读真表，用独立 fake 避免真实网络抓取；
    // 其余全部是真 Repository + 真 DataSource + 真 SQL。
    const fakeIngest = {
      resyncById: jest.fn(async (sourceId: string) => {
        const rows = await sql(
          `SELECT id FROM kb_source_schedules WHERE "sourceId" = $1`,
          [sourceId],
        );
        if (rows.length !== 1) throw new Error("source missing");
        return { documentsUpserted: 2 };
      }),
    } as unknown as KbIngestService;
    const schedSvc = new KbIngestScheduleService(
      repo(KbSourceSchedule),
      repo(KbSourceScheduleRun),
      repo(KbSource),
      fakeIngest,
      dataSource,
    );
    const sched = await schedSvc.create(member, {
      sourceId: kbSourceId,
      intervalMinutes: 10,
    });
    const initialNextRun = await sql(
      `SELECT "nextRunAt", "intervalMinutes", "enabled" FROM kb_source_schedules WHERE id = $1`,
      [sched.id],
    );
    expect(initialNextRun).toHaveLength(1);
    expect(initialNextRun[0].enabled).toBe(true);

    // 把 nextRunAt 拨到过去，再调用真实到期认领 SQL（条件写并推进 nextRunAt）
    const past = new Date(Date.now() - 60_000);
    await sql(`UPDATE kb_source_schedules SET "nextRunAt" = $1 WHERE id = $2`, [
      past,
      sched.id,
    ]);
    const claimNow = new Date();
    // 直接调用生产 runDueSchedules：条件 UPDATE 原子认领 + 推进 nextRunAt +
    // 写入 kb_source_schedule_runs 与计划摘要（真 PG 检验 Tuple 修复不回归）。
    expect(await schedSvc.runDueSchedules(claimNow)).toBe(1);
    const afterClaim = await sql(
      `SELECT "nextRunAt", "lastStatus", "lastError" FROM kb_source_schedules WHERE id = $1`,
      [sched.id],
    );
    expect(new Date(afterClaim[0].nextRunAt).getTime()).toBeGreaterThan(
      past.getTime(),
    );
    expect(new Date(afterClaim[0].nextRunAt).getTime()).toBeGreaterThanOrEqual(
      claimNow.getTime() + 9 * 60_000,
    );
    expect(afterClaim[0].lastStatus).toBe("ok");
    expect(afterClaim[0].lastError).toBeNull();
    // 只认领一次：nextRunAt 已推到未来，再跑一轮不再到期
    expect(await schedSvc.runDueSchedules(claimNow)).toBe(0);
    expect(
      await count("kb_source_schedule_runs", `"scheduleId" = $1`, [sched.id]),
    ).toBe(1);

    // 手动立即运行再写一条 runs 行
    const manualRun = await schedSvc.runNow(member, sched.id);
    expect(manualRun.run.status).toBe("ok");
    expect(
      await count("kb_source_schedule_runs", `"scheduleId" = $1`, [sched.id]),
    ).toBe(2);
    const runRows = await sql(
      `SELECT status, "documentsUpserted" FROM kb_source_schedule_runs WHERE "scheduleId" = $1`,
      [sched.id],
    );
    expect(runRows.every((r: { status: string }) => r.status === "ok")).toBe(
      true,
    );
    expect(runRows[0].documentsUpserted).toBe(2);

    // ── ③ guardrails ────────────────────────────────────────────────────
    const grSvc = new GuardrailsService(
      repo(GuardrailPolicy),
      repo(GuardrailHit),
    );
    const secret = "sk-r45-realpg-secret-token";
    const redactText = `output: token=${uid("redacted")}`;
    const blockPolicy = await grSvc.createPolicy(admin, {
      name: uid("gr-block"),
      direction: "output",
      action: "block",
      priority: 10,
      rules: [{ type: "secret", label: "secret" }],
    });
    const redactPolicy = await grSvc.createPolicy(admin, {
      name: uid("gr-redact"),
      direction: "output",
      action: "redact",
      priority: 5,
      rules: [{ type: "keyword", pattern: "token=", label: "kw-token" }],
    });
    const text = `output: token=${secret}`;
    const blockRes = await grSvc.evaluateText("output", text);
    expect(blockRes.action).toBe("block");
    expect(blockRes.blocked).toBe(true);
    expect(blockRes.hits.length).toBeGreaterThan(0);

    // 删除 block 策略后，redact 命中且原文不出现在输出与 excerpt 中
    await grSvc.deletePolicy(admin, blockPolicy.id);
    expect(await count("guardrail_policies", `id = $1`, [blockPolicy.id])).toBe(
      0,
    );
    const evalRes = await grSvc.evaluate(admin, {
      direction: "output",
      text: redactText,
      persist: true,
    });
    expect(evalRes.action).toBe("redact");
    expect(evalRes.blocked).toBe(false);
    expect(evalRes.output).not.toContain("token=");
    expect(evalRes.output).not.toContain(secret);
    const hitRows = await sql(
      `SELECT excerpt, action, "policyId" FROM guardrail_hits WHERE "userId" = $1`,
      [String(admin.id)],
    );
    expect(hitRows.length).toBeGreaterThanOrEqual(1);
    expect(
      hitRows.some((r: { policyId: string }) => r.policyId === redactPolicy.id),
    ).toBe(true);
    for (const hit of hitRows) {
      expect(hit.excerpt).not.toContain(secret);
      expect(hit.excerpt).not.toContain("token=");
    }
    // 删除 redact 策略后不再命中
    await grSvc.deletePolicy(admin, redactPolicy.id);
    const afterDelete = await grSvc.evaluateText("output", redactText);
    expect(afterDelete.action).toBe("allow");
    expect(afterDelete.hits).toHaveLength(0);
  });

  it("④ agent-evals + ⑤ shift-swaps + ⑥ user-feedback：事务落库、聚合与重复提交冲突", async () => {
    // ── ④ agent-evals ───────────────────────────────────────────────────
    const evalSvc = new AgentEvalsService(
      repo(EvalDataset),
      repo(EvalCase),
      repo(EvalRun),
      repo(EvalCaseResult),
      dataSource,
    );
    const dataset = await evalSvc.createDataset(member, {
      name: uid("eval-ds"),
      scope: "team",
    });
    await evalSvc.createCase(member, dataset.id, {
      input: "case-A",
      weight: 3,
      orderIndex: 0,
    });
    await evalSvc.createCase(member, dataset.id, {
      input: "case-B",
      weight: 1,
      orderIndex: 1,
    });
    const run = await evalSvc.createRun(member, dataset.id, {});
    expect(run.results).toHaveLength(2);
    expect(await count("eval_case_results", `"runId" = $1`, [run.id])).toBe(2);
    const snapshotInput = await sql(
      `SELECT "inputSnapshot" FROM eval_case_results WHERE "runId" = $1 ORDER BY "inputSnapshot"`,
      [run.id],
    );
    expect(
      snapshotInput.map((r: { inputSnapshot: string }) => r.inputSnapshot),
    ).toEqual(["case-A", "case-B"]);

    const first = run.results.find((r) => r.inputSnapshot === "case-A")!;
    const second = run.results.find((r) => r.inputSnapshot === "case-B")!;
    await evalSvc.submitResult(member, run.id, first.id, { passed: true });
    const midRun = await sql(
      `SELECT status, "settledCases", "passedCases", "passRate" FROM eval_runs WHERE id = $1`,
      [run.id],
    );
    expect(midRun[0].status).toBe("running");
    expect(midRun[0].settledCases).toBe(1);
    expect(midRun[0].passedCases).toBe(1);
    expect(Number(midRun[0].passRate)).toBe(100);

    await evalSvc.submitResult(member, run.id, second.id, { passed: false });
    const finalRun = await sql(
      `SELECT status, "settledCases", "passedCases", "failedCases", "passRate", "completedAt" FROM eval_runs WHERE id = $1`,
      [run.id],
    );
    expect(finalRun[0].status).toBe("completed");
    expect(finalRun[0].settledCases).toBe(2);
    expect(finalRun[0].passedCases).toBe(1);
    expect(finalRun[0].failedCases).toBe(1);
    // 加权：3/(3+1)=75%
    expect(Number(finalRun[0].passRate)).toBe(75);
    expect(finalRun[0].completedAt).not.toBeNull();
    await expect(
      evalSvc.submitResult(member, run.id, second.id, { passed: true }),
    ).rejects.toMatchObject({
      errorCode: "AGENT_EVAL_INVALID_STATE",
      status: 409,
    });

    // ── ⑤ shift-swaps ───────────────────────────────────────────────────
    const swapSvc = new ShiftSwapService(
      repo(ShiftSwap),
      repo(User),
      dataSource,
    );
    const start = new Date(Date.now() + 3_600_000);
    const end = new Date(start.getTime() + 3_600_000);
    const swap = await swapSvc.create(admin, {
      scheduleId,
      targetUserId: member.id,
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      reason: uid("swap"),
    });
    expect(
      await count("shift_swaps", `id = $1 AND status = 'pending_peer'`, [
        swap.id,
      ]),
    ).toBe(1);
    await swapSvc.accept(member, swap.id);
    expect(
      await count("shift_swaps", `id = $1 AND status = 'pending_admin'`, [
        swap.id,
      ]),
    ).toBe(1);
    const approved = await swapSvc.decide(admin, swap.id, {
      decision: "approve",
      note: "ok",
    });
    expect(approved.status).toBe("approved");
    expect(approved.overrideId).toBeTruthy();
    const swapRow = await sql(
      `SELECT status, "overrideId", "adminDecidedByUserId" FROM shift_swaps WHERE id = $1`,
      [swap.id],
    );
    expect(swapRow[0].status).toBe("approved");
    expect(swapRow[0].overrideId).toBe(approved.overrideId);
    expect(swapRow[0].adminDecidedByUserId).toBe(admin.id);
    const overrideRows = await sql(
      `SELECT id, "scheduleId", "userId", reason FROM oncall_overrides WHERE id = $1`,
      [approved.overrideId],
    );
    expect(overrideRows).toHaveLength(1);
    expect(overrideRows[0].scheduleId).toBe(scheduleId);
    expect(overrideRows[0].userId).toBe(member.id);
    expect(overrideRows[0].reason).toContain(String(admin.id));
    await expect(
      swapSvc.decide(admin, swap.id, { decision: "approve" }),
    ).rejects.toMatchObject({
      errorCode: "SHIFT_SWAP_INVALID_STATE",
      status: 409,
    });
    expect(
      await count("oncall_overrides", `"scheduleId" = $1`, [scheduleId]),
    ).toBe(1);

    // ── ⑥ user-feedback ─────────────────────────────────────────────────
    const fbSvc = new UserFeedbackService(
      repo(UserFeedback),
      repo(UserFeedbackVote),
      dataSource,
    );
    const feedback = await fbSvc.create(member, {
      title: uid("fb"),
      content: "真 PG 反馈正文",
      category: "improvement",
    });
    expect(
      await count(
        "user_feedback",
        `id = $1 AND status = 'open' AND "voteCount" = 0`,
        [feedback.id],
      ),
    ).toBe(1);

    const v1 = await fbSvc.toggleVote(outsider, feedback.id);
    expect(v1).toEqual({ voted: true, voteCount: 1 });
    expect(
      await count("user_feedback_votes", `"feedbackId" = $1`, [feedback.id]),
    ).toBe(1);
    expect(
      await count("user_feedback", `id = $1 AND "voteCount" = 1`, [
        feedback.id,
      ]),
    ).toBe(1);

    const v2 = await fbSvc.toggleVote(outsider, feedback.id);
    expect(v2).toEqual({ voted: false, voteCount: 0 });
    expect(
      await count("user_feedback_votes", `"feedbackId" = $1`, [feedback.id]),
    ).toBe(0);
    expect(
      await count("user_feedback", `id = $1 AND "voteCount" = 0`, [
        feedback.id,
      ]),
    ).toBe(1);

    await fbSvc.triage(admin, feedback.id, {
      status: "planned",
      priority: "high",
      adminNote: "已排期",
    });
    const fbRow = await sql(
      `SELECT status, priority, "adminNote", "triagedByUserId", "triagedAt" FROM user_feedback WHERE id = $1`,
      [feedback.id],
    );
    expect(fbRow[0].status).toBe("planned");
    expect(fbRow[0].priority).toBe("high");
    expect(fbRow[0].adminNote).toBe("已排期");
    expect(fbRow[0].triagedByUserId).toBe(String(admin.id));
    expect(fbRow[0].triagedAt).not.toBeNull();
  });

  it("⑦ kb-comments + ⑧ service-requests + ⑨ compliance-checks + ⑩ personal-automations：事务/条件写/时间线落库", async () => {
    // ── ⑦ kb-comments ───────────────────────────────────────────────────
    const cmtSvc = new KbCommentsService(repo(KbComment), dataSource);
    const parent = await cmtSvc.create(member, {
      docId: kbDocId,
      content: uid("cmt-parent"),
    });
    const reply = await cmtSvc.create(outsider, {
      docId: kbDocId,
      parentId: parent.id,
      content: uid("cmt-reply"),
    });
    expect(reply.parentId).toBe(parent.id);
    expect(await count("kb_comments", `"parentId" = $1`, [parent.id])).toBe(1);

    await cmtSvc.resolve(member, parent.id);
    const resolvedRow = await sql(
      `SELECT status, "resolvedByUserId", "resolvedAt" FROM kb_comments WHERE id = $1`,
      [parent.id],
    );
    expect(resolvedRow[0].status).toBe("resolved");
    expect(resolvedRow[0].resolvedByUserId).toBe(String(member.id));
    expect(resolvedRow[0].resolvedAt).not.toBeNull();

    await cmtSvc.reopen(member, parent.id);
    const reopenedRow = await sql(
      `SELECT status, "resolvedByUserId", "resolvedAt" FROM kb_comments WHERE id = $1`,
      [parent.id],
    );
    expect(reopenedRow[0].status).toBe("open");
    expect(reopenedRow[0].resolvedByUserId).toBeNull();
    expect(reopenedRow[0].resolvedAt).toBeNull();

    await cmtSvc.remove(member, parent.id);
    expect(await count("kb_comments", `id = $1`, [parent.id])).toBe(0);
    expect(await count("kb_comments", `id = $1`, [reply.id])).toBe(0);

    // ── ⑧ service-requests ──────────────────────────────────────────────
    const srSvc = new ServiceRequestsService(
      repo(ServiceRequestTemplate),
      repo(ServiceRequest),
      repo(ServiceRequestEvent),
    );
    const template = await srSvc.createTemplate(admin, {
      name: uid("sr-tpl"),
      fields: [
        { key: "reason", label: "事由", type: "text", required: true },
        {
          key: "level",
          label: "级别",
          type: "select",
          options: ["low", "high"],
          required: true,
        },
      ],
    });
    await expect(
      srSvc.create(member, {
        templateId: template.id,
        title: uid("sr-bad"),
        formData: { level: "low" },
      }),
    ).rejects.toMatchObject({ errorCode: "SERVICE_REQUEST_INVALID_FORM" });
    expect(
      await count("service_requests", `"templateId" = $1`, [template.id]),
    ).toBe(0);

    const request = await srSvc.create(member, {
      templateId: template.id,
      title: uid("sr-ok"),
      formData: { reason: "需要开通权限", level: "high" },
    });
    expect(
      await count("service_requests", `id = $1 AND status = 'submitted'`, [
        request.id,
      ]),
    ).toBe(1);
    await srSvc.approve(admin, request.id, { note: "批准" });
    await srSvc.start(admin, request.id, {});
    await srSvc.fulfill(admin, request.id, { note: "已开通" });
    const srRow = await sql(
      `SELECT status, "approverUserId", "assigneeUserId", "fulfilledAt", "fulfillNote" FROM service_requests WHERE id = $1`,
      [request.id],
    );
    expect(srRow[0].status).toBe("fulfilled");
    expect(srRow[0].approverUserId).toBe(String(admin.id));
    expect(srRow[0].assigneeUserId).toBe(String(admin.id));
    expect(srRow[0].fulfilledAt).not.toBeNull();
    expect(srRow[0].fulfillNote).toBe("已开通");
    const events = await sql(
      `SELECT action FROM service_request_events WHERE "requestId" = $1 ORDER BY "createdAt" ASC, id ASC`,
      [request.id],
    );
    expect(events.map((e: { action: string }) => e.action)).toEqual([
      "submitted",
      "approved",
      "started",
      "fulfilled",
    ]);

    // ── ⑨ compliance-checks ─────────────────────────────────────────────
    const ccSvc = new ComplianceChecksService(
      repo(ComplianceCheckTemplate),
      repo(ComplianceCheckRun),
      repo(ComplianceCheckResult),
      dataSource,
    );
    const ccTpl = await ccSvc.createTemplate(admin, {
      name: uid("cc-tpl"),
      items: [
        { key: "mfa", title: "MFA 开启", severity: "high" },
        { key: "audit", title: "审计留存", severity: "medium" },
      ],
    });
    const ccRun = await ccSvc.startRun(member, { templateId: ccTpl.id });
    expect(ccRun.results).toHaveLength(2);
    expect(
      await count("compliance_check_results", `"runId" = $1`, [ccRun.id]),
    ).toBe(2);
    await ccSvc.patchResult(member, ccRun.id, ccRun.results[0].id, {
      passed: true,
    });
    const ccMid = await sql(
      `SELECT status, "passedItems", "failedItems" FROM compliance_check_runs WHERE id = $1`,
      [ccRun.id],
    );
    expect(ccMid[0].status).toBe("in_progress");
    expect(ccMid[0].passedItems).toBe(1);
    expect(ccMid[0].failedItems).toBe(0);
    await ccSvc.patchResult(member, ccRun.id, ccRun.results[1].id, {
      passed: false,
      note: "缺留存",
    });
    const ccFinal = await sql(
      `SELECT status, "totalItems", "passedItems", "failedItems", "completedAt" FROM compliance_check_runs WHERE id = $1`,
      [ccRun.id],
    );
    expect(ccFinal[0].status).toBe("completed");
    expect(ccFinal[0].totalItems).toBe(2);
    expect(ccFinal[0].passedItems).toBe(1);
    expect(ccFinal[0].failedItems).toBe(1);
    expect(ccFinal[0].completedAt).not.toBeNull();
    expect(
      await count(
        "compliance_check_results",
        `"runId" = $1 AND "checkedByUserId" = $2`,
        [ccRun.id, String(member.id)],
      ),
    ).toBe(2);

    // ── ⑩ personal-automations ──────────────────────────────────────────
    const paSvc = new PersonalAutomationsService(
      repo(PersonalAutomation),
      repo(PersonalAutomationRun),
    );
    const pa = await paSvc.create(member, {
      name: uid("pa"),
      triggerType: "mention",
      triggerConfig: { keyword: "urgent" },
      actionType: "record",
    });
    expect(
      await count("personal_automations", `id = $1 AND "runCount" = 0`, [
        pa.id,
      ]),
    ).toBe(1);
    const manual = await paSvc.run(member, pa.id);
    expect(manual.status).toBe("ok");
    expect(manual.detail).toBe("recorded");
    expect(
      await count(
        "personal_automation_runs",
        `"automationId" = $1 AND status = 'ok' AND detail = 'recorded'`,
        [pa.id],
      ),
    ).toBe(1);
    const paRow = await sql(
      `SELECT "runCount", "lastRunAt" FROM personal_automations WHERE id = $1`,
      [pa.id],
    );
    expect(paRow[0].runCount).toBe(1);
    expect(paRow[0].lastRunAt).not.toBeNull();

    // dispatchEvent：关键词不匹配不落库；匹配则落 run 且 runCount 递增
    const noMatch = await paSvc.dispatchEvent(String(member.id), "mention", {
      keyword: "normal",
    });
    expect(noMatch.matched).toBe(0);
    expect(
      await count("personal_automation_runs", `"automationId" = $1`, [pa.id]),
    ).toBe(1);

    const matched = await paSvc.dispatchEvent(String(member.id), "mention", {
      keyword: "urgent-review",
    });
    expect(matched.matched).toBe(1);
    expect(matched.runs).toHaveLength(1);
    expect(
      await count("personal_automation_runs", `"automationId" = $1`, [pa.id]),
    ).toBe(2);
    const paAfter = await sql(
      `SELECT "runCount", "triggerConfig" FROM personal_automations WHERE id = $1`,
      [pa.id],
    );
    expect(paAfter[0].runCount).toBe(2);
    expect(paAfter[0].triggerConfig).toEqual({ keyword: "urgent" });
    const dispatchRunRow = await sql(
      `SELECT payload, "ownerUserId" FROM personal_automation_runs WHERE "automationId" = $1 AND payload->>'keyword' = 'urgent-review'`,
      [pa.id],
    );
    expect(dispatchRunRow).toHaveLength(1);
    expect(dispatchRunRow[0].ownerUserId).toBe(String(member.id));

    // 源码中 guardrails 的 persist 预览走 evaluate，此处也确认 AppError 契约可用
    expect(new AppError("INVALID_VALUE_FORMAT")).toBeInstanceOf(Error);
  });
});
