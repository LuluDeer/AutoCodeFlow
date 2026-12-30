/**
 * R352 员工定时运行控制 v1 · 切片 C —— 真 PG 真实进程内集成验收
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP）。
 *
 * 契约：docs/plan/employee-trigger-control-v1.md §2.3 C1–C4（冻结）。
 * 覆盖：
 *  C1 停用：disable → GET(enabled-only) 不再返回，GET?includeDisabled=true 返回
 *     enabled=false；再 disable 幂等 200；nextRunAt/lastRunAt 原样保留；
 *     enable 后 enabled=true 且 nextRunAt 重算（DB 哨兵被改写）；审计各 1 行。
 *  C2 立即运行：published trigger → 201 ran + sessionId；真 `agent_sessions`
 *     employee_run 行、真 `agent_thread` system 锚点、排队 jobId=sessionId、
 *     audit `employee.run` + `employee.trigger.run`；nextRunAt/lastRunAt 不变；
 *     R351 `GET runs` 出现该会话。
 *  C3 skipped：版本 deprecated / 员工 archived → 201 skipped，零会话/零线程/
 *     零入队/零 `employee.run` 审计；audit `employee.trigger.run` 记 skipped。
 *  C4 保护：不存在员工 404 EMPLOYEE_NOT_FOUND；trigger 不属于员工 404
 *     EMPLOYEE_TRIGGER_NOT_FOUND；非 ADMIN 403；非法 cron enable 409
 *     EMPLOYEE_TRIGGER_INVALID_CRON，失败路径零副作用。
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-trigger-control-v1/patch/）：
 *  ① disable 只改内存返回、不写 DB ⇒ C1 的 DB / GET 断言转红；
 *  ② run-now 短路不调 `EmployeeRunService`（伪造 ran+sessionId）⇒ C2 的
 *     `agent_sessions` 行断言转红。
 *  两处均 `cp` 快照 → 临时改 → 跑红 → `cp` 逐字还原 → `diff -q` 0 →
 *  sha256 一致 → 复跑全绿。
 *
 * 隔离：独立 schema `etrc_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 40 / 74 / 78 / 86 / 89 / 99 / 206（agent_sessions 全列）+ 209 / 210 / 211 /
 * 212 / 213 / 215 / 216 / 217 / 222（员工域）。结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-trigger-control-real-pg
 */
import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { AddAgentRuntimeTables1790000000040 } from "../src/migrations/1790000000040-AddAgentRuntimeTables";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentSessionCreatedBy1790000000078 } from "../src/migrations/1790000000078-AddAgentSessionCreatedBy";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddAgentEvents1790000000089 } from "../src/migrations/1790000000089-AddAgentEvents";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddAgentSessionReviewDedup1790000000206 } from "../src/migrations/1790000000206-AddAgentSessionReviewDedup";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { CreateEmployeeTriggerRuns1790000000259 } from "../src/migrations/1790000000259-CreateEmployeeTriggerRuns";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { CreateSystemEmployeeGrants1790000000216 } from "../src/migrations/1790000000216-CreateSystemEmployeeGrants";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeGrantRequest1790000000222 } from "../src/migrations/1790000000222-CreateEmployeeGrantRequest";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeTrigger } from "../src/modules/employee/entities/employee-trigger.entity";
import { EmployeeTriggerRun } from "../src/modules/employee/entities/employee-trigger-run.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import { AgentStep } from "../src/modules/agent/entities/agent-step.entity";
import { AgentToolCall } from "../src/modules/agent/entities/agent-tool-call.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";

import { EmployeeController } from "../src/modules/employee/employee.controller";
import { EmployeeService } from "../src/modules/employee/employee.service";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
import { EmployeeTriggerService } from "../src/modules/employee/trigger/employee-trigger.service";
import { EmployeeTriggerRunService } from "../src/modules/employee/trigger/employee-trigger-run.service";
import { EmployeeTriggerVisibilityService } from "../src/modules/employee/employee-trigger-visibility.service";
import { EmployeeTriggerControlService } from "../src/modules/employee/employee-trigger-control.service";
import { EmployeeUsageService } from "../src/modules/employee/employee-usage.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeRunService } from "../src/modules/employee/trigger/employee-run.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentBudgetService } from "../src/modules/agent/runtime/agent-budget.service";
import { AgentNotifyService } from "../src/modules/agent/runtime/agent-notify.service";
import { SchedulerService } from "../src/modules/scheduler/scheduler.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { computeNextCronFirePoint } from "../src/modules/task/fire-point.util";

import {
  DB,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  readTriggerRows,
  seedEmployee,
  type DbHarness,
} from "./employee-trigger-visibility-real-pg.helpers";
import {
  countSessionsForEmployee,
  readAuditRows,
  readSessionRow,
  readThreadBySession,
  readTriggerById,
  seedTrigger,
  updateTrigger,
} from "./employee-trigger-control-real-pg.helpers";
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";
import { AddStructuredCancellationFields1790000000465 } from "../src/migrations/1790000000465-AddStructuredCancellationFields";

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `etrc_${RUN}`;
const AGENT_QUEUE = "agent-jobs";
const CRON = "0 9 * * *";
const TZ = "Asia/Shanghai";

const ADMIN = {
  id: 4811,
  username: "etrc-admin",
  email: "etrc-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
const NORMAL = {
  id: 4812,
  username: "etrc-user",
  email: "etrc-user@autoflow.local",
  role: "user",
  isActive: true,
} as const;

/** 测试用认证桩：`x-test-role` 选 ADMIN/NORMAL；RolesGuard 仍按真实 role 生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = String(req.headers["x-test-role"] ?? "admin");
    if (role !== "admin" && role !== "user") throw new UnauthorizedException();
    req.user = role === "admin" ? ADMIN : NORMAL;
    return true;
  },
};

let h: DbHarness | null = null;
let moduleRef: TestingModule;
let app: INestApplication;
const queueAdd = jest.fn(async (..._args: unknown[]) => undefined);

const asRole = (
  r: request.Test,
  role: "admin" | "user" = "admin",
): request.Test => r.set("x-test-role", role);

const post = (
  url: string,
  body: Record<string, unknown> = {},
  role: "admin" | "user" = "admin",
): request.Test =>
  asRole(request(app.getHttpServer()).post(url), role).send(body);

const get = (url: string, role: "admin" | "user" = "admin"): request.Test =>
  asRole(request(app.getHttpServer()).get(url), role);

const triggersUrl = (employeeId: string, qs = ""): string =>
  `/api/employees/${employeeId}/triggers${qs}`;
const runsUrl = (employeeId: string): string =>
  `/api/employees/${employeeId}/runs`;
const actionUrl = (
  employeeId: string,
  triggerId: string,
  action: "disable" | "enable" | "run-now",
): string => `/api/employees/${employeeId}/triggers/${triggerId}/${action}`;

/** 发布链 seed：建员工 → 建草稿版本（1 条 cron）→ 发布，返回 triggerId。 */
async function publishEmployeeWithTrigger(opts: {
  name: string;
  goal?: string;
  capabilitySet?: string[];
}): Promise<{ employeeId: string; versionId: string; triggerId: string }> {
  const created = await post("/api/employees", { name: opts.name }).expect(201);
  const employeeId = created.body.id as string;
  const version = await post(`/api/employees/${employeeId}/versions`, {
    capabilitySet: opts.capabilitySet ?? [],
    triggerConfig: [
      {
        kind: "cron",
        expression: CRON,
        timezone: TZ,
        params: opts.goal ? { goal: opts.goal } : {},
      },
    ],
  }).expect(201);
  const versionId = version.body.id as string;
  await post(
    `/api/employees/${employeeId}/versions/${versionId}/publish`,
  ).expect(201);
  const rows = (await get(triggersUrl(employeeId)).expect(200)).body as Record<
    string,
    any
  >[];
  if (rows.length !== 1) {
    throw new Error(`publish 后应恰好 1 条启用触发器（实际 ${rows.length}）`);
  }
  return { employeeId, versionId, triggerId: rows[0].id as string };
}

function ms(value: unknown): number {
  return new Date(String(value)).getTime();
}

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
  await createAuditLogsTable(h);
  for (const migration of [
    new AddAgentRuntimeTables1790000000040(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentSessionCreatedBy1790000000078(),
    new AddAgentContextFoldLedger1790000000086(),
    new AddAgentEvents1790000000089(),
    new AddBacklogReenqueueCount1790000000099(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddEmployeeTriggers1790000000210(),
    new CreateEmployeeTriggerRuns1790000000259(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new CreateSystemEmployeeGrants1790000000216(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new CreateEmployeeGrantRequest1790000000222(),
    new AddAuditLogHashChain1790000000379(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddMemoryEpisodeKind1790000000260(),
    new AddMemoryImportanceAndStatus1790000000288(),
    new AddMemoryPendingReviewStatus1790000000291(),
    new AddMemoryVitality1790000000341(),
    new AddAgentSessionAssignedToUser1790000000376(),
    new AddSubagentTimeoutAt1790000000337(),
    new AddAgentSessionTitleMeta1790000000347(),
    new AddAgentSessionReviewDedup1790000000206(),
    new AddStructuredCancellationFields1790000000465(),
  ]) {
    await migration.up(h.qr);
  }

  const sessionEntities = [AgentSession, AgentStep, AgentToolCall];
  const employeeEntities = [
    Employee,
    EmployeeVersion,
    EmployeeTrigger,
    EmployeeTriggerRun,
    AgentThread,
    EmployeeGrant,
    Capability,
  ];

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [...employeeEntities, ...sessionEntities, AuditLog],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        ...employeeEntities,
        ...sessionEntities,
        AuditLog,
      ]),
    ],
    controllers: [EmployeeController],
    providers: [
      EmployeeService,
      EmployeeVersionService,
      EmployeeTriggerService,
      EmployeeTriggerRunService,
      EmployeeTriggerVisibilityService,
      EmployeeThreadService,
      EmployeeRunService,
      // R352 A 的控制服务：repo(EmployeeTrigger/Employee) 由 forFeature 提供，
      // EmployeeRunService 在下方真装配，AuditService 用真实现。
      EmployeeTriggerControlService,
      // 真运营链：真 AgentSessionService（写真 agent_sessions 行）+ 真 thread/run。
      AgentSessionService,
      AgentBudgetService,
      { provide: AgentNotifyService, useValue: { sessionFinished: jest.fn() } },
      { provide: ConfigService, useValue: { get: () => undefined } },
      // 真 AuditService（真 repo + 真 DataSource 写真 audit_logs）。
      AuditService,
      // 控制器构造器的既有依赖：本切片不调用其方法，给空桩仅满足 DI。
      { provide: EmployeeUsageService, useValue: {} },
      {
        provide: SchedulerService,
        useValue: {
          isLeader: () => false,
          getStats: () => ({ isLeader: false }),
        },
      },
      { provide: getQueueToken(AGENT_QUEUE), useValue: { add: queueAdd } },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await destroyDbHarness(h, SCHEMA);
});

describe("R352 定时运行控制 · 真 PG 验收（C1–C4）", () => {
  it("C1 停用/启用：enabled 翻转、时间戳保留与重算、幂等、审计各 1 行", async () => {
    const { employeeId, triggerId } = await publishEmployeeWithTrigger({
      name: "R352-C1-主员工",
    });
    const lastRunSentinel = "2026-12-09T10:00:00Z";
    await updateTrigger(h!, triggerId, { lastRunAt: lastRunSentinel });
    const before = (await get(triggersUrl(employeeId)).expect(200))
      .body as Record<string, any>[];
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      id: triggerId,
      enabled: true,
      cronExpression: CRON,
      timezone: TZ,
    });
    const nextRunAtBefore = ms(before[0].nextRunAt);
    expect(Number.isNaN(nextRunAtBefore)).toBe(false);
    expect(ms(before[0].lastRunAt)).toBe(ms(lastRunSentinel));

    // disable：返回 enabled=false，nextRunAt/lastRunAt 原样保留。
    const disabled = await post(
      actionUrl(employeeId, triggerId, "disable"),
    ).expect(200);
    expect(disabled.body).toMatchObject({ id: triggerId, enabled: false });
    expect(ms(disabled.body.nextRunAt)).toBe(nextRunAtBefore);
    expect(ms(disabled.body.lastRunAt)).toBe(ms(lastRunSentinel));

    // R351 兼容口径：默认 GET 只返回 enabled=true；includeDisabled=true 才带停用行。
    const enabledOnly = (await get(triggersUrl(employeeId)).expect(200))
      .body as Record<string, any>[];
    expect(enabledOnly.some((row) => row.id === triggerId)).toBe(false);
    const withDisabled = (
      await get(triggersUrl(employeeId, "?includeDisabled=true")).expect(200)
    ).body as Record<string, any>[];
    expect(withDisabled).toHaveLength(1);
    expect(withDisabled[0]).toMatchObject({
      id: triggerId,
      enabled: false,
      cronExpression: CRON,
    });
    expect(ms(withDisabled[0].nextRunAt)).toBe(nextRunAtBefore);
    expect(ms(withDisabled[0].lastRunAt)).toBe(ms(lastRunSentinel));

    // DB 事实：disable 真落库（不只改内存/返回值），且时间戳一个都没动。
    const afterDisable = await readTriggerById(h!, triggerId);
    expect(afterDisable).toMatchObject({ enabled: false });
    expect(afterDisable?.nextRunAt?.getTime()).toBe(nextRunAtBefore);
    expect(afterDisable?.lastRunAt?.getTime()).toBe(ms(lastRunSentinel));

    // 幂等：再次 disable 仍 200、状态不变、不得重复写审计。
    const disabledAgain = await post(
      actionUrl(employeeId, triggerId, "disable"),
    ).expect(200);
    expect(disabledAgain.body).toMatchObject({ id: triggerId, enabled: false });
    expect(ms(disabledAgain.body.nextRunAt)).toBe(nextRunAtBefore);
    const disableAudits = await readAuditRows(
      h!,
      "employee.trigger.disable",
      employeeId,
    );
    expect(disableAudits).toHaveLength(1);
    expect(disableAudits[0]).toMatchObject({ resource: "employee" });
    expect(disableAudits[0].detail).toMatchObject({
      employeeId,
      triggerId,
      cronExpression: CRON,
    });

    // enable 的重算证明：先把 next_run_at 改成哨兵，enable 必须改写它。
    const staleSentinel = "2099-01-01T00:00:00Z";
    await updateTrigger(h!, triggerId, { nextRunAt: staleSentinel });
    const expectedBefore = computeNextCronFirePoint(CRON, TZ)!.getTime();
    const enabled = await post(
      actionUrl(employeeId, triggerId, "enable"),
    ).expect(200);
    const expectedAfter = computeNextCronFirePoint(CRON, TZ)!.getTime();
    expect(enabled.body).toMatchObject({ id: triggerId, enabled: true });
    const recomputed = ms(enabled.body.nextRunAt);
    expect([expectedBefore, expectedAfter]).toContain(recomputed);
    expect(recomputed).not.toBe(ms(staleSentinel));
    expect(ms(enabled.body.lastRunAt)).toBe(ms(lastRunSentinel));

    const afterEnable = await readTriggerById(h!, triggerId);
    expect(afterEnable).toMatchObject({ enabled: true });
    expect(afterEnable?.nextRunAt?.getTime()).toBe(recomputed);
    expect(afterEnable?.lastRunAt?.getTime()).toBe(ms(lastRunSentinel));
    const visibleAgain = (await get(triggersUrl(employeeId)).expect(200))
      .body as Record<string, any>[];
    expect(visibleAgain).toHaveLength(1);
    expect(visibleAgain[0]).toMatchObject({ id: triggerId, enabled: true });
    expect(ms(visibleAgain[0].nextRunAt)).toBe(recomputed);

    const enableAudits = await readAuditRows(
      h!,
      "employee.trigger.enable",
      employeeId,
    );
    expect(enableAudits).toHaveLength(1);
    expect(enableAudits[0]).toMatchObject({ resource: "employee" });
    expect(enableAudits[0].detail).toMatchObject({
      employeeId,
      triggerId,
      cronExpression: CRON,
    });
  });

  it("C2 立即运行：201 ran + sessionId、真 session/thread/queue/审计、时间戳不变、R351 runs 可见", async () => {
    const { employeeId, versionId, triggerId } =
      await publishEmployeeWithTrigger({
        name: "R352-C2-员工",
        goal: "手动运行目标",
      });
    const lastRunSentinel = "2026-12-09T08:00:00Z";
    await updateTrigger(h!, triggerId, { lastRunAt: lastRunSentinel });
    const triggerBefore = await readTriggerById(h!, triggerId);
    const beforeRows = (await get(triggersUrl(employeeId)).expect(200))
      .body as Record<string, any>[];
    expect(ms(beforeRows[0].lastRunAt)).toBe(ms(lastRunSentinel));

    queueAdd.mockClear();
    const run = await post(actionUrl(employeeId, triggerId, "run-now")).expect(
      201,
    );
    expect(run.body.status).toBe("ran");
    const sessionId = run.body.sessionId as string;
    expect(typeof sessionId).toBe("string");
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);

    // 真会话行：kind/status/source/createdBy/上下文快照。
    const session = await readSessionRow(h!, sessionId);
    expect(session).not.toBeNull();
    expect(session).toMatchObject({
      id: sessionId,
      kind: "employee_run",
      status: "pending",
      triggerSource: "cron:employee_trigger",
      createdBy: "system:employee_trigger",
      title: "R352-C2-员工 · 定时执行",
    });
    expect(session?.contextJson).toMatchObject({
      employeeId,
      versionId,
      triggerId,
      instruction: "手动运行目标",
      projectId: null,
    });

    // 真线程锚点：system 主体、锁定版本、会话级 S 空、资源范围 global。
    const thread = await readThreadBySession(h!, sessionId);
    expect(thread).not.toBeNull();
    expect(thread).toMatchObject({
      employeeId,
      employeeVersionId: versionId,
      sessionId,
      principalKind: "system",
      userId: null,
      status: "active",
      sessionResourceScope: "global",
    });
    expect(thread?.sessionCapabilities).toEqual([]);

    // 入队 jobId 必须是该会话（不是伪造 sessionId 的短路）。
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [jobName, jobData, jobOpts] = queueAdd.mock.calls[0] as unknown as [
      string,
      Record<string, any>,
      Record<string, any>,
    ];
    expect(jobName).toBe("run");
    expect(jobData).toMatchObject({ sessionId });
    expect(jobOpts).toMatchObject({ jobId: sessionId });

    // 审计：execute 的 employee.run + 控制动作的 employee.trigger.run。
    const runAudits = await readAuditRows(h!, "employee.run", employeeId);
    expect(runAudits).toHaveLength(1);
    expect(runAudits[0]).toMatchObject({ resource: "employee" });
    expect(runAudits[0].detail).toMatchObject({
      sessionId,
      triggerId,
      versionId,
    });
    const ctrlAudits = await readAuditRows(
      h!,
      "employee.trigger.run",
      employeeId,
    );
    expect(ctrlAudits).toHaveLength(1);
    expect(ctrlAudits[0]).toMatchObject({ resource: "employee" });
    expect(ctrlAudits[0].detail).toMatchObject({
      employeeId,
      triggerId,
      status: "ran",
      sessionId,
    });

    // 调度时间戳不变（手动运行不是调度拍）。
    const triggerAfter = await readTriggerById(h!, triggerId);
    expect(triggerAfter?.nextRunAt?.getTime()).toBe(
      triggerBefore?.nextRunAt?.getTime(),
    );
    expect(triggerAfter?.lastRunAt?.getTime()).toBe(ms(lastRunSentinel));
    expect(triggerAfter?.enabled).toBe(true);

    // R351 只读读面能看见这条运行。
    const runs = await get(runsUrl(employeeId)).expect(200);
    expect(runs.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(runs.body.data).toHaveLength(1);
    expect(runs.body.data[0]).toMatchObject({
      sessionId,
      threadId: thread!.id,
      status: "pending",
      title: "R352-C2-员工 · 定时执行",
      triggerSource: "cron:employee_trigger",
    });
  });

  it("C3 skipped：版本 deprecated / 员工 archived → 201 skipped、零会话零入队、审计记 skipped", async () => {
    const cases: Array<{
      label: string;
      name: string;
      seed: {
        versionStatus?: "deprecated";
        employeeStatus?: "archived";
      };
    }> = [
      {
        label: "版本 deprecated",
        name: "R352-C3-弃用版本员工",
        seed: { versionStatus: "deprecated" },
      },
      {
        label: "员工 archived",
        name: "R352-C3-归档员工",
        seed: { employeeStatus: "archived" },
      },
    ];
    for (const c of cases) {
      const seeded = await seedEmployee(h!, {
        name: c.name,
        versionStatus: c.seed.versionStatus ?? "published",
        employeeStatus: c.seed.employeeStatus ?? "published",
      });
      const nextRunAt = "2027-01-01T00:00:00Z";
      const lastRunAt = "2026-12-01T00:00:00Z";
      const triggerId = await seedTrigger(h!, {
        employeeId: seeded.employeeId,
        versionId: seeded.versionId,
        cronExpression: CRON,
        nextRunAt,
        lastRunAt,
      });

      queueAdd.mockClear();
      const res = await post(
        actionUrl(seeded.employeeId, triggerId, "run-now"),
      ).expect(201);
      expect(res.body.status).toBe("skipped");
      expect(res.body.sessionId ?? null).toBeNull();

      // 零会话 / 零线程 / 零入队 / 零 employee.run 审计。
      expect(await countSessionsForEmployee(h!, seeded.employeeId)).toBe(0);
      expect(queueAdd).not.toHaveBeenCalled();
      expect(
        await readAuditRows(h!, "employee.run", seeded.employeeId),
      ).toHaveLength(0);

      // 审计仍记 skipped（便于运营判断），detail 无 sessionId。
      const audits = await readAuditRows(
        h!,
        "employee.trigger.run",
        seeded.employeeId,
      );
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ resource: "employee" });
      expect(audits[0].detail).toMatchObject({ triggerId, status: "skipped" });
      expect(audits[0].detail?.sessionId ?? null).toBeNull();

      // 手动运行不推进调度拍：next/last 原样。
      const trigger = await readTriggerById(h!, triggerId);
      expect(trigger?.nextRunAt?.getTime()).toBe(ms(nextRunAt));
      expect(trigger?.lastRunAt?.getTime()).toBe(ms(lastRunAt));
      expect(trigger?.enabled).toBe(true);
    }
  });

  it("C4 保护：404 员工/trigger 归属、403 非 ADMIN、409 非法 cron、失败零副作用", async () => {
    const missingEmployee = randomUUID();
    for (const action of ["disable", "enable", "run-now"] as const) {
      const res = await post(
        actionUrl(missingEmployee, randomUUID(), action),
      ).expect(404);
      expect(res.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");
    }

    const owner = await seedEmployee(h!, { name: "R352-C4-归属员工" });
    const other = await seedEmployee(h!, { name: "R352-C4-其它员工" });
    const ownerTrigger = await seedTrigger(h!, {
      employeeId: owner.employeeId,
      versionId: owner.versionId,
      cronExpression: CRON,
      nextRunAt: "2027-01-01T00:00:00Z",
    });
    for (const action of ["disable", "enable", "run-now"] as const) {
      const res = await post(
        actionUrl(other.employeeId, ownerTrigger, action),
      ).expect(404);
      expect(res.body.errorCode).toBe("EMPLOYEE_TRIGGER_NOT_FOUND");
    }
    // 不存在 trigger（员工存在）同样是归属 404。
    const ghost = await post(
      actionUrl(other.employeeId, randomUUID(), "run-now"),
    ).expect(404);
    expect(ghost.body.errorCode).toBe("EMPLOYEE_TRIGGER_NOT_FOUND");

    // 非 ADMIN：三个动作都 403，且不改状态、不写审计。
    for (const action of ["disable", "enable", "run-now"] as const) {
      const res = await post(
        actionUrl(owner.employeeId, ownerTrigger, action),
        {},
        "user",
      ).expect(403);
      // 403 来自 RolesGuard（非 AppError）：顶层 code=HTTP 403，errorCode 保持 null。
      expect(res.body.code).toBe(403);
    }
    expect((await readTriggerById(h!, ownerTrigger))?.enabled).toBe(true);
    expect(
      await readAuditRows(h!, "employee.trigger.disable", owner.employeeId),
    ).toHaveLength(0);
    expect(
      await readAuditRows(h!, "employee.trigger.run", owner.employeeId),
    ).toHaveLength(0);

    // 非法 cron：enable 必须 409 EMPLOYEE_TRIGGER_INVALID_CRON，失败零副作用。
    const broken = await seedEmployee(h!, { name: "R352-C4-坏cron员工" });
    const brokenNextRunAt = "2027-02-01T00:00:00Z";
    const brokenTrigger = await seedTrigger(h!, {
      employeeId: broken.employeeId,
      versionId: broken.versionId,
      cronExpression: "not-a-cron",
      enabled: false,
      nextRunAt: brokenNextRunAt,
    });
    const invalid = await post(
      actionUrl(broken.employeeId, brokenTrigger, "enable"),
    ).expect(409);
    expect(invalid.body.errorCode).toBe("EMPLOYEE_TRIGGER_INVALID_CRON");
    const still = await readTriggerById(h!, brokenTrigger);
    expect(still).toMatchObject({ enabled: false });
    expect(still?.nextRunAt?.getTime()).toBe(ms(brokenNextRunAt));
    expect(
      await readAuditRows(h!, "employee.trigger.enable", broken.employeeId),
    ).toHaveLength(0);
    expect(
      await countRows(h!, "employee_trigger", `"id" = $1`, [brokenTrigger]),
    ).toBe(1);
    // 对照：ownerTrigger 仍然启用（403/404 路径均未误改）。
    const ownerRow = await readTriggerRows(h!, owner.employeeId);
    expect(ownerRow.filter((row) => row.id === ownerTrigger)).toHaveLength(1);
    expect(ownerRow[0].enabled).toBe(true);
  });
});
