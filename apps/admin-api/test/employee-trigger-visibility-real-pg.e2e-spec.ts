/**
 * R351 员工定时运行可见性 v1 · 切片 C —— 真 PG 真实进程内集成验收
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP）。
 *
 * 契约：docs/plan/employee-trigger-visibility-v1.md §2.3 C1–C3（冻结）。
 * 覆盖：
 *  C1 发布链同步触发器：先发布 v1（1 条 cron），再发布 v2（2 条 cron）→
 *     GET /employees/:id/triggers 恰好 2 条 enabled=true、nextRunAt 非空、
 *     timezone 正确且按 nextRunAt ASC；DB 直读 v1 行 enabled=false（不删行）；
 *  C2 runs 查询隔离：同员工 2 条 employee_run、其它员工 1 条 employee_run、
 *     普通 employee_chat 1 条 → 只返回同员工 2 条，total=2，createdAt DESC；
 *     pageSize=1 两页无重复；
 *  C3 保护：非 ADMIN 403；不存在员工 404 EMPLOYEE_NOT_FOUND；无触发器 []；
 *     无 run 空页。
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-trigger-visibility-v1/patch/）：
 *  ① runs 查询员工过滤条件置真（OR TRUE）⇒ C2 串员工/串 chat 断言转红；
 *  ② triggers 查询员工过滤条件置真（OR TRUE）⇒ C1 条数断言转红；
 *  两处均 `cp` 快照 → 临时改 → 跑红 → `cp` 逐字还原 → `diff -q` 0 →
 *  sha256 一致 → 复跑全绿。
 *
 * 隔离：独立 schema `etrg_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 40 / 74 / 78 / 86 / 99 / 206（agent_sessions 全列）+ 209 / 210 / 211 /
 * 212 / 213 / 215 / 216 / 217 / 222（员工域）。结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-trigger-visibility-real-pg
 */
import { randomUUID } from "node:crypto";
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
import { CreateEmployeeGrantRequest1790000000222 } from "../src/migrations/1790000000222-CreateEmployeeGrantRequest";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeTrigger } from "../src/modules/employee/entities/employee-trigger.entity";
import { EmployeeTriggerRun } from "../src/modules/employee/entities/employee-trigger-run.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { EmployeeController } from "../src/modules/employee/employee.controller";
import { EmployeeService } from "../src/modules/employee/employee.service";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
import { EmployeeTriggerService } from "../src/modules/employee/trigger/employee-trigger.service";
import { EmployeeTriggerRunService } from "../src/modules/employee/trigger/employee-trigger-run.service";
import { EmployeeTriggerVisibilityService } from "../src/modules/employee/employee-trigger-visibility.service";
// R352 给 EmployeeController 追加的运营动作依赖：本 spec 只读可见性，空桩仅满足 DI。
import { EmployeeTriggerControlService } from "../src/modules/employee/employee-trigger-control.service";
import { EmployeeUsageService } from "../src/modules/employee/employee-usage.service";
import { EmployeeRunService } from "../src/modules/employee/trigger/employee-run.service";
import { SchedulerService } from "../src/modules/scheduler/scheduler.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import {
  DB,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  exec,
  readTriggerRows,
  seedEmployee,
  seedSession,
  seedThread,
  type DbHarness,
} from "./employee-trigger-visibility-real-pg.helpers";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `etrg_${RUN}`;

const ADMIN = {
  id: 4801,
  username: "etrg-admin",
  email: "etrg-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
const NORMAL = {
  id: 4802,
  username: "etrg-user",
  email: "etrg-user@autoflow.local",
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

const triggersUrl = (employeeId: string): string =>
  `/api/employees/${employeeId}/triggers`;
const runsUrl = (employeeId: string, qs = ""): string =>
  `/api/employees/${employeeId}/runs${qs}`;

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
  await createAuditLogsTable(h);
  for (const migration of [
    new AddAgentRuntimeTables1790000000040(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentSessionCreatedBy1790000000078(),
    new AddAgentContextFoldLedger1790000000086(),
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
    new CreateEmployeeGrantRequest1790000000222(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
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
  ]) {
    await migration.up(h.qr);
  }
  await exec(
    h,
    `INSERT INTO "users" ("id", "username") VALUES (4901, 'etrg-chat-user')`,
  );

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [
          Employee,
          EmployeeVersion,
          EmployeeTrigger,
          EmployeeTriggerRun,
          EmployeeGrant,
          AuditLog,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeTrigger,
        EmployeeTriggerRun,
        EmployeeGrant,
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
      { provide: EmployeeTriggerControlService, useValue: {} },
      // 真 AuditService（真 repo + 真 DataSource 写真 audit_logs）。
      AuditService,
      // 控制器构造器的既有依赖：本切片不调用其方法，给空桩仅满足 DI。
      { provide: EmployeeUsageService, useValue: {} },
      // 触发器发布链只走 syncTriggers；runService 的调度执行不在本 spec 覆盖。
      { provide: EmployeeRunService, useValue: { execute: jest.fn() } },
      {
        provide: SchedulerService,
        useValue: { getStats: () => ({ isLeader: false }) },
      },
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

describe("R351 定时运行可见性 · 真 PG 验收（C1–C3）", () => {
  it("C1 发布 v2 同步触发器：GET 恰好 2 条 enabled / nextRunAt 非空 / timezone 正确；旧版本行禁用不删", async () => {
    const created = await post("/api/employees", {
      name: "R351-C1-主员工",
    }).expect(201);
    const employeeId = created.body.id as string;

    const v1 = await post(`/api/employees/${employeeId}/versions`, {
      capabilitySet: [],
      triggerConfig: [
        {
          kind: "cron",
          expression: "0 9 * * *",
          timezone: "Asia/Shanghai",
          params: { goal: "旧计划" },
        },
      ],
    }).expect(201);
    await post(
      `/api/employees/${employeeId}/versions/${v1.body.id}/publish`,
    ).expect(201);

    const v2 = await post(`/api/employees/${employeeId}/versions`, {
      capabilitySet: [],
      triggerConfig: [
        {
          kind: "cron",
          expression: "15 8 * * *",
          timezone: "Asia/Shanghai",
          params: { goal: "晨报" },
        },
        {
          kind: "cron",
          expression: "0 18 * * *",
          timezone: "America/New_York",
        },
      ],
    }).expect(201);
    await post(
      `/api/employees/${employeeId}/versions/${v2.body.id}/publish`,
    ).expect(201);

    // 对照员工：若 triggers 查询退化为全表，本员工的 2 条会把 C1 条数顶红。
    const control = await post("/api/employees", {
      name: "R351-C1-对照员工",
    }).expect(201);
    const cv = await post(`/api/employees/${control.body.id}/versions`, {
      capabilitySet: [],
      triggerConfig: [
        { kind: "cron", expression: "1 7 * * *", timezone: "Asia/Shanghai" },
        { kind: "cron", expression: "2 7 * * *", timezone: "Asia/Shanghai" },
      ],
    }).expect(201);
    await post(
      `/api/employees/${control.body.id}/versions/${cv.body.id}/publish`,
    ).expect(201);

    const res = await get(triggersUrl(employeeId)).expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(2);
    for (const row of res.body as Record<string, any>[]) {
      expect(row).toMatchObject({ kind: "cron", enabled: true });
      expect(row.nextRunAt).toBeTruthy();
      expect(Number.isNaN(Date.parse(row.nextRunAt))).toBe(false);
      expect(new Date(row.nextRunAt).getTime()).toBeGreaterThan(Date.now());
      expect(row.lastRunAt).toBeNull();
    }
    const byCron = new Map(
      (res.body as Record<string, any>[]).map((row) => [
        row.cronExpression,
        row,
      ]),
    );
    expect(byCron.get("15 8 * * *")?.timezone).toBe("Asia/Shanghai");
    expect(byCron.get("0 18 * * *")?.timezone).toBe("America/New_York");

    const times = (res.body as Record<string, any>[]).map((row) =>
      new Date(row.nextRunAt).getTime(),
    );
    expect(times).toEqual([...times].sort((a, b) => a - b));

    // DB 事实：v1 的旧触发器只停用、不删除；v2 的 2 条新行 enabled=true。
    const dbRows = await readTriggerRows(h!, employeeId);
    expect(dbRows).toHaveLength(3);
    const oldRows = dbRows.filter(
      (row) => row.employeeVersionId === (v1.body.id as string),
    );
    expect(oldRows).toHaveLength(1);
    expect(oldRows[0]).toMatchObject({
      cronExpression: "0 9 * * *",
      enabled: false,
      lastRunAt: null,
    });
    const newRows = dbRows.filter(
      (row) => row.employeeVersionId === (v2.body.id as string),
    );
    expect(newRows).toHaveLength(2);
    expect(newRows.every((row) => row.enabled)).toBe(true);
    expect(newRows.every((row) => row.nextRunAt !== null)).toBe(true);
    expect(
      newRows.find((row) => row.cronExpression === "15 8 * * *")?.params,
    ).toMatchObject({ goal: "晨报" });
    expect(
      await countRows(h!, "employee_trigger", `"employee_id" = $1`, [
        employeeId,
      ]),
    ).toBe(3);
    // 对照员工确实有 2 条启用触发器（反假绿②成立的前提）。
    expect(
      await countRows(
        h!,
        "employee_trigger",
        `"employee_id" = $1 AND "enabled" = true`,
        [control.body.id],
      ),
    ).toBe(2);
  });

  it("C2 runs 只返回同员工 employee_run：total=2、createdAt DESC、pageSize=1 两页", async () => {
    const target = await seedEmployee(h!, { name: "R351-C2-目标员工" });
    const other = await seedEmployee(h!, { name: "R351-C2-其它员工" });

    const t1 = await seedSession(h!, {
      kind: "employee_run",
      status: "succeeded",
      title: "同员工运行-较新",
      createdAt: "2026-12-10 08:00:00",
    });
    const th1 = await seedThread(h!, {
      employeeId: target.employeeId,
      versionId: target.versionId,
      sessionId: t1,
      lastActiveAt: "2026-12-10 08:05:00",
    });
    const t2 = await seedSession(h!, {
      kind: "employee_run",
      status: "failed",
      title: "同员工运行-较旧",
      createdAt: "2026-12-10 07:00:00",
    });
    const th2 = await seedThread(h!, {
      employeeId: target.employeeId,
      versionId: target.versionId,
      sessionId: t2,
      lastActiveAt: "2026-12-10 07:05:00",
    });
    const otherRun = await seedSession(h!, {
      kind: "employee_run",
      status: "succeeded",
      title: "其它员工运行（不得串入）",
      createdAt: "2026-12-10 09:00:00",
    });
    await seedThread(h!, {
      employeeId: other.employeeId,
      versionId: other.versionId,
      sessionId: otherRun,
      lastActiveAt: "2026-12-10 09:05:00",
    });
    const chat = await seedSession(h!, {
      kind: "employee_chat",
      status: "succeeded",
      title: "普通 chat（不得混入）",
      createdBy: "user:4901",
      triggerSource: "user:4901",
      createdAt: "2026-12-10 10:00:00",
    });
    await seedThread(h!, {
      employeeId: target.employeeId,
      versionId: target.versionId,
      sessionId: chat,
      principalKind: "user",
      userId: 4901,
      lastActiveAt: "2026-12-10 10:05:00",
    });

    const res = await get(runsUrl(target.employeeId)).expect(200);
    expect(res.body).toMatchObject({ total: 2, page: 1, pageSize: 20 });
    const rows = res.body.data as Record<string, any>[];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.sessionId)).toEqual([t1, t2]);
    expect(rows.map((row) => row.threadId)).toEqual([th1, th2]);
    expect(rows.map((row) => row.title)).toEqual([
      "同员工运行-较新",
      "同员工运行-较旧",
    ]);
    expect(rows.map((row) => row.status)).toEqual(["succeeded", "failed"]);
    expect(
      rows.every((row) => row.triggerSource === "cron:employee_trigger"),
    ).toBe(true);
    expect(rows.every((row) => typeof row.createdAt === "string")).toBe(true);
    expect(rows.every((row) => row.lastActiveAt !== null)).toBe(true);
    const returnedIds = rows.map((row) => row.sessionId);
    expect(returnedIds).not.toContain(otherRun);
    expect(returnedIds).not.toContain(chat);

    const page1 = await get(
      runsUrl(target.employeeId, "?page=1&pageSize=1"),
    ).expect(200);
    expect(page1.body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(page1.body.data).toHaveLength(1);
    expect(page1.body.data[0].sessionId).toBe(t1);
    const page2 = await get(
      runsUrl(target.employeeId, "?page=2&pageSize=1"),
    ).expect(200);
    expect(page2.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.data[0].sessionId).toBe(t2);
  });

  it("C3 保护：非 ADMIN 403、不存在员工 404、无触发器 []、无 run 空页", async () => {
    const empty = await seedEmployee(h!, { name: "R351-C3-空员工" });

    const missingTrigger = await get(triggersUrl(randomUUID())).expect(404);
    expect(missingTrigger.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");
    const missingRun = await get(runsUrl(randomUUID())).expect(404);
    expect(missingRun.body.errorCode).toBe("EMPLOYEE_NOT_FOUND");

    await get(triggersUrl(empty.employeeId), "user").expect(403);
    await get(runsUrl(empty.employeeId), "user").expect(403);

    const emptyTriggers = await get(triggersUrl(empty.employeeId)).expect(200);
    expect(emptyTriggers.body).toEqual([]);

    const emptyRuns = await get(runsUrl(empty.employeeId)).expect(200);
    expect(emptyRuns.body).toEqual({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    const emptyPage2 = await get(
      runsUrl(empty.employeeId, "?page=2&pageSize=5"),
    ).expect(200);
    expect(emptyPage2.body).toEqual({
      data: [],
      total: 0,
      page: 2,
      pageSize: 5,
    });
  });
});
