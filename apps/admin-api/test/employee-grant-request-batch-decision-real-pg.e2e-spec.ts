/**
 * R350 员工授权体验 v2 · 切片 D —— 真 PG 真实进程内集成验收（AGENTS §4.4 第 3 级）
 *
 * 契约：docs/plan/employee-grant-experience-v2.md §2.4 D1–D5（冻结）。
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP + 真 `AuditService`
 * 写真 `audit_logs`；仅鉴权传输桩为内存替身（同既有真 PG 夹具口径）。
 *
 * 覆盖：
 *  D1 目录搜索：3 个已发布员工（研发/财务/运营），q=研 只研发、q=财务 只财务、
 *     q= 返回 3、无匹配 0、total/分页正确（分页在过滤后）；
 *  D2 批量批准成功：2 条 pending → requested=2/succeeded=2/failed=[]；真 grant
 *     2 行 active；2 条 request approved；2 条 approve 审计；用户 desk 出现 2 员工；
 *  D3 部分成功：3 条 pending，先人工 approve 1 条，再 batch-approve 全部 3 →
 *     succeeded=2/failed=1（EMPLOYEE_GRANT_REQUEST_NOT_PENDING）；先处理项 grant
 *     行数不变，其余 2 条各 1 个 grant，审计 2 条对应成功项；
 *  D4 批量拒绝：2 条 pending → succeeded=2/failed=[]；无 grant、2 条 reject 审计；
 *  D5 保护：空 ids / 51 ids / 重复 id / 非法 uuid ⇒ 400 VALIDATION_FAILED；非 ADMIN
 *     403；不存在的 id 在批次中为 failed=EMPLOYEE_GRANT_REQUEST_NOT_FOUND，其它项继续成功。
 *
 * 隔离：独立 schema `egbd_${RUN}`，只允许连 `*_test` 库；业务迁移按依赖跑
 * 103（capabilities）+ 209 / 210 / 211 / 215 / 217 / 222，另加 107 / 213 供实体依赖；
 * 结束 DROP SCHEMA … CASCADE。
 *
 * 跑法：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand employee-grant-request-batch-decision-real-pg
 *
 * 反假绿（人工执行，产物在 artifacts/verification/employee-grant-request-batch-v1/patch/）：
 *  ① 批量 approve 不调用单条 approve（短路返回成功）⇒ D2 的真 grant 行断言转红；
 *  ② 部分成功把 failed 项也计为 succeeded ⇒ D3 的状态/计数断言转红；
 *  两处均 `cp` 快照 → 临时改 → 跑红 → `cp` 逐字还原 → `diff -q` 0 → sha256 一致 → 复跑全绿。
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

import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../src/migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../src/migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeTriggers1790000000210 } from "../src/migrations/1790000000210-AddEmployeeTriggers";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../src/migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../src/migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../src/migrations/1790000000231-AddEmployeeClone";
import { CreateEmployeeGrantRequest1790000000222 } from "../src/migrations/1790000000222-CreateEmployeeGrantRequest";

import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { EmployeeGrantRequest } from "../src/modules/employee/entities/employee-grant-request.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeGrantService } from "../src/modules/employee/employee-grant.service";
import { EmployeeGrantRequestController } from "../src/modules/employee/employee-grant-request.controller";
import { EmployeeGrantRequestService } from "../src/modules/employee/employee-grant-request.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import {
  DB,
  countAuditRows,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  exec,
  readAuditRows,
  readGrantRows,
  readRequestRow,
  seedEmployeeWithTitle,
  seedUser,
  type DbHarness,
} from "./employee-grant-request-batch-decision-real-pg.helpers";
import { CreateCapabilityVersions1790000000253 } from "../src/migrations/1790000000253-CreateCapabilityVersions";
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `egbd_${RUN}`;

const USER_A = {
  id: 4751,
  username: "egbd-a",
  email: "egbd-a@autoflow.local",
  role: "user",
  isActive: true,
} as const;
const ADMIN_USER = {
  id: 4750,
  username: "egbd-admin",
  email: "egbd-admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;
const USERS = new Map<number, typeof USER_A | typeof ADMIN_USER>([
  [USER_A.id, USER_A],
  [ADMIN_USER.id, ADMIN_USER],
]);

/** 测试用认证桩：`x-test-user` 选定已 seed 的真实用户；RolesGuard 仍按真实 role 生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers["x-test-user"];
    if (!raw) throw new UnauthorizedException();
    const user = USERS.get(Number(raw));
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  },
};

/** 工位读面依赖的下游替身：本 spec 不启动会话，只满足 DI（同既有真 PG 夹具口径）。 */
const fakeSessions = {
  create: jest.fn(async () => ({ id: randomUUID(), status: "pending" })),
  finish: jest.fn(async () => undefined),
};
const fakeStream = {
  sendMessageAndResume: jest.fn(async () => ({ action: "queued" })),
};

let h: DbHarness | null = null;
let moduleRef: TestingModule;
let app: INestApplication;

// 夹具（beforeAll / 用例内回填；用例顺序执行，同既有真 PG 夹具口径）。
const d1 = { rnd: "", fin: "", ops: "", draft: "" };
const d2 = {
  employees: [] as string[],
  requests: [] as string[],
  grantIds: [] as string[],
};
const d3 = {
  employees: [] as string[],
  requests: [] as string[],
  firstGrantId: "",
};
const d4 = { employees: [] as string[], requests: [] as string[] };
const d5 = { employee: "", request: "", missing: "" };

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

/** 目录搜索：q 显式进 URL（空串也要发 `q=`，验证「空串等价无过滤」）。 */
const getDirectory = (
  userId: number,
  q: string,
  page = 1,
  pageSize = 100,
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get(
      `/api/employee-desk/directory?q=${encodeURIComponent(q)}&page=${page}&pageSize=${pageSize}`,
    ),
  );

const getDesk = (userId: number): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).get("/api/employee-desk?page=1&pageSize=100"),
  );

const applyAccess = (
  userId: number,
  employeeId: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    userId,
    request(app.getHttpServer()).post(
      `/api/employee-desk/${employeeId}/access-requests`,
    ),
  ).send(body);

const approve = (
  id: string,
  body: Record<string, unknown> = {},
): request.Test =>
  asUser(
    ADMIN_USER.id,
    request(app.getHttpServer()).post(
      `/api/employee-grant-requests/${id}/approve`,
    ),
  ).send(body);

const postBatch = (
  userId: number,
  action: "batch-approve" | "batch-reject",
  ids: string[],
  note?: string,
): request.Test => {
  const body: Record<string, unknown> = { ids };
  if (note !== undefined) body.note = note;
  return asUser(
    userId,
    request(app.getHttpServer()).post(`/api/employee-grant-requests/${action}`),
  ).send(body);
};

const batchApprove = (ids: string[], note?: string): request.Test =>
  postBatch(ADMIN_USER.id, "batch-approve", ids, note);
const batchReject = (ids: string[], note?: string): request.Test =>
  postBatch(ADMIN_USER.id, "batch-reject", ids, note);

const idsOf = (rows: Record<string, any>[]): string[] =>
  rows.map((row) => row.employeeId);

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);
  await createAuditLogsTable(h);
  for (const migration of [
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddEmployeeTriggers1790000000210(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new CreateEmployeeGrantRequest1790000000222(),
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
    new AddAuditLogHashChain1790000000379(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddMemoryEpisodeKind1790000000260(),
    new AddMemoryImportanceAndStatus1790000000288(),
    new AddMemoryPendingReviewStatus1790000000291(),
    new AddMemoryVitality1790000000341(),
    new AddAgentSessionAssignedToUser1790000000376(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentContextFoldLedger1790000000086(),
    new AddBacklogReenqueueCount1790000000099(),
    new AddSubagentTimeoutAt1790000000337(),
    new AddAgentSessionTitleMeta1790000000347(),
  ]) {
    await migration.up(h.qr);
  }

  await seedUser(h, { ...USER_A, password: "p@ss-A-never-in-audit" });
  await seedUser(h, { ...ADMIN_USER, password: "p@ss-ADMIN-never-in-audit" });
  await exec(
    h,
    `INSERT INTO "capabilities" ("id", "key", "kind", "label", "manifest", "enabled", "createdBy")
     VALUES ($1, 'report.daily', 'skill', '日报生成', '{}'::jsonb, true, 'egbd-e2e'),
            ($2, 'notify.send', 'skill', '通知发送', '{}'::jsonb, true, 'egbd-e2e')`,
    [randomUUID(), randomUUID()],
  );

  // D1：恰好 3 个已发布员工 + 1 个草稿（草稿不得出现在目录搜索结果）。
  const rnd = await seedEmployeeWithTitle(h, {
    name: "研发助手",
    title: "研发工程师",
    capabilitySet: ["report.daily"],
  });
  d1.rnd = rnd.employeeId;
  const fin = await seedEmployeeWithTitle(h, {
    name: "财务助手",
    title: "财务专员",
    capabilitySet: ["report.daily"],
  });
  d1.fin = fin.employeeId;
  const ops = await seedEmployeeWithTitle(h, {
    name: "运营助手",
    title: "运营专员",
    capabilitySet: ["notify.send"],
  });
  d1.ops = ops.employeeId;
  const draft = await seedEmployeeWithTitle(h, {
    name: "研发实习生",
    title: "研发实习生",
    employeeStatus: "draft",
    capabilitySet: ["report.daily"],
  });
  d1.draft = draft.employeeId;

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
          EmployeeGrant,
          EmployeeGrantRequest,
          AgentThread,
          Capability,
          User,
          AuditLog,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeGrant,
        EmployeeGrantRequest,
        AgentThread,
        Capability,
        User,
        AuditLog,
      ]),
    ],
    controllers: [EmployeeDeskController, EmployeeGrantRequestController],
    providers: [
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      EmployeeThreadService,
      EmployeeGrantService,
      EmployeeDeskService,
      EmployeeGrantRequestService,
      // 真 AuditService（真 repo + 真 DataSource 写真 audit_logs）。
      AuditService,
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

describe("R350 员工授权体验 v2 · 真 PG 验收（D1–D5）", () => {
  it("D1 目录搜索：q 过滤 name/title、q= 全量、无匹配 0、total/分页正确", async () => {
    const rnd = await getDirectory(USER_A.id, "研").expect(200);
    expect(rnd.body).toMatchObject({ total: 1, page: 1, pageSize: 100 });
    expect(rnd.body.data).toHaveLength(1);
    expect(rnd.body.data[0]).toMatchObject({
      employeeId: d1.rnd,
      name: "研发助手",
      title: "研发工程师",
      grantState: "none",
      pendingRequestId: null,
    });

    // title 也参与匹配：只有研发员工的 title 含「工程师」。
    const titleOnly = await getDirectory(USER_A.id, "工程师").expect(200);
    expect(titleOnly.body.total).toBe(1);
    expect(idsOf(titleOnly.body.data)).toEqual([d1.rnd]);

    const fin = await getDirectory(USER_A.id, "财务").expect(200);
    expect(fin.body.total).toBe(1);
    expect(idsOf(fin.body.data)).toEqual([d1.fin]);

    const ops = await getDirectory(USER_A.id, "运营").expect(200);
    expect(ops.body.total).toBe(1);
    expect(idsOf(ops.body.data)).toEqual([d1.ops]);

    const all = await getDirectory(USER_A.id, "").expect(200);
    expect(all.body).toMatchObject({ total: 3, page: 1, pageSize: 100 });
    expect(
      (all.body.data as Record<string, any>[]).map((r) => r.employeeId).sort(),
    ).toEqual([d1.rnd, d1.fin, d1.ops].sort());
    expect(idsOf(all.body.data)).not.toContain(d1.draft);

    // trim 后空串等价无过滤。
    const blank = await getDirectory(USER_A.id, "   ").expect(200);
    expect(blank.body.total).toBe(3);

    const none = await getDirectory(USER_A.id, "不存在").expect(200);
    expect(none.body).toMatchObject({ total: 0, page: 1, pageSize: 100 });
    expect(none.body.data).toEqual([]);

    // 分页在过滤后计算：全量 pageSize=2 两页 2+1；过滤后 pageSize=1 仍 total=1。
    const page1 = await getDirectory(USER_A.id, "", 1, 2).expect(200);
    expect(page1.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(page1.body.data).toHaveLength(2);
    const page2 = await getDirectory(USER_A.id, "", 2, 2).expect(200);
    expect(page2.body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(page2.body.data).toHaveLength(1);
    const filteredPage = await getDirectory(USER_A.id, "研", 1, 1).expect(200);
    expect(filteredPage.body).toMatchObject({ total: 1, page: 1, pageSize: 1 });
    expect(filteredPage.body.data).toHaveLength(1);
  });

  it("D2 批量批准 2 条 pending：2 成功、2 grant active、2 approve 审计、desk 2 员工", async () => {
    for (const suffix of ["甲", "乙"]) {
      const seeded = await seedEmployeeWithTitle(h!, {
        name: `D2-审批员工${suffix}`,
        title: "客服专员",
        capabilitySet: ["report.daily"],
      });
      d2.employees.push(seeded.employeeId);
    }
    for (const [index, employeeId] of d2.employees.entries()) {
      const created = await applyAccess(USER_A.id, employeeId, {
        reason: `D2 申请 ${index + 1}`,
      }).expect(201);
      d2.requests.push(created.body.id);
    }

    const deskBefore = await getDesk(USER_A.id).expect(200);
    expect(idsOf(deskBefore.body.data)).not.toContain(d2.employees[0]);
    expect(idsOf(deskBefore.body.data)).not.toContain(d2.employees[1]);

    const res = await batchApprove(d2.requests, "D2 批量批准").expect(200);
    expect(res.body.requested).toBe(2);
    expect(res.body.failed).toEqual([]);
    expect(res.body.succeeded).toHaveLength(2);
    expect(
      res.body.succeeded.map((row: Record<string, any>) => row.id),
    ).toEqual(d2.requests);
    for (const row of res.body.succeeded as Record<string, any>[]) {
      expect(row.status).toBe("approved");
      expect(row.grantId).toBeTruthy();
    }
    d2.grantIds = (res.body.succeeded as Record<string, any>[]).map(
      (row) => row.grantId,
    );

    // 先断言真 employee_grant 行（反假绿①「短路返回成功不调用 approve」必须在此转红）：
    // 每员工 1 行 active，字段齐全。
    for (const [index, employeeId] of d2.employees.entries()) {
      const grants = await readGrantRows(h!, employeeId, USER_A.id);
      expect(grants).toHaveLength(1);
      expect(grants[0]).toMatchObject({
        id: d2.grantIds[index],
        employeeId,
        userId: USER_A.id,
        principalKind: "user",
        principalRef: null,
        capabilitySubset: [],
        scopeJson: {},
        quota: {},
        deviceBinding: [],
        expiryAt: null,
        status: "active",
        grantedBy: ADMIN_USER.username,
        revokedAt: null,
      });
    }

    // 真 request 行：2 条 approved，grant_id 与响应一致。
    for (const [index, requestId] of d2.requests.entries()) {
      const row = await readRequestRow(h!, requestId);
      expect(row).toMatchObject({
        status: "approved",
        decidedBy: ADMIN_USER.username,
        decisionNote: "D2 批量批准",
        grantId: d2.grantIds[index],
      });
      expect(row?.decidedAt).toBeTruthy();
    }
    expect(
      await countRows(
        h!,
        "employee_grant_request",
        `"id"::text = ANY($1::text[]) AND "status" = 'approved'`,
        [d2.requests],
      ),
    ).toBe(2);

    // 真 audit_logs：恰好 2 条 approve，明细逐条对得上；无 batch 级额外审计。
    const audits = await readAuditRows(
      h!,
      "employee.grant.request.approve",
      d2.requests,
    );
    expect(audits).toHaveLength(2);
    expect(audits.map((row) => row.resourceId).sort()).toEqual(
      [...d2.requests].sort(),
    );
    for (const audit of audits) {
      const index = d2.requests.indexOf(audit.resourceId!);
      expect(audit).toMatchObject({
        userId: ADMIN_USER.id,
        username: ADMIN_USER.username,
        resource: "employee_grant_request",
        result: "success",
      });
      expect(audit.detail).toMatchObject({
        requestId: audit.resourceId,
        employeeId: d2.employees[index],
        userId: USER_A.id,
        grantId: d2.grantIds[index],
        note: "D2 批量批准",
        decidedBy: ADMIN_USER.username,
      });
    }
    expect(await countAuditRows(h!, "employee.grant.request.approve")).toBe(2);

    // 用户 desk：出现 2 个员工，grant.id 与响应一致。
    const desk = await getDesk(USER_A.id).expect(200);
    expect(desk.body.total).toBe(2);
    const deskRows = desk.body.data as Record<string, any>[];
    for (const [index, employeeId] of d2.employees.entries()) {
      const item = deskRows.find((row) => row.employeeId === employeeId);
      expect(item).toBeTruthy();
      expect(item?.grant.id).toBe(d2.grantIds[index]);
    }
  });

  it("D3 部分成功：先人工批 1 条再批 3 条 → 2 成功 / 1 NOT_PENDING，先处理 grant 行不变", async () => {
    for (const suffix of ["甲", "乙", "丙"]) {
      const seeded = await seedEmployeeWithTitle(h!, {
        name: `D3-审批员工${suffix}`,
        title: "数据分析员",
        capabilitySet: ["report.daily"],
      });
      d3.employees.push(seeded.employeeId);
    }
    for (const [index, employeeId] of d3.employees.entries()) {
      const created = await applyAccess(USER_A.id, employeeId, {
        reason: `D3 申请 ${index + 1}`,
      }).expect(201);
      d3.requests.push(created.body.id);
    }

    const manual = await approve(d3.requests[0], {
      note: "D3 先人工批准",
    }).expect(200);
    d3.firstGrantId = manual.body.grantId;
    const firstBefore = await readGrantRows(h!, d3.employees[0], USER_A.id);
    expect(firstBefore).toHaveLength(1);
    expect(firstBefore[0].id).toBe(d3.firstGrantId);

    const res = await batchApprove(d3.requests, "D3 批量批准").expect(200);
    expect(res.body.requested).toBe(3);
    expect(res.body.succeeded).toHaveLength(2);
    expect(
      res.body.succeeded.map((row: Record<string, any>) => row.id),
    ).toEqual([d3.requests[1], d3.requests[2]]);
    expect(res.body.failed).toEqual([
      {
        id: d3.requests[0],
        errorCode: "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
      },
    ]);
    const successGrantIds = (res.body.succeeded as Record<string, any>[]).map(
      (row) => row.grantId,
    );
    for (const row of res.body.succeeded as Record<string, any>[]) {
      expect(row.status).toBe("approved");
      expect(row.grantId).toBeTruthy();
    }

    // 先处理的那条：状态/grant 都不变（不重复建 grant）。
    const firstAfter = await readGrantRows(h!, d3.employees[0], USER_A.id);
    expect(firstAfter).toHaveLength(1);
    expect(firstAfter[0].id).toBe(d3.firstGrantId);
    expect(await readRequestRow(h!, d3.requests[0])).toMatchObject({
      status: "approved",
      grantId: d3.firstGrantId,
    });
    expect(
      await countAuditRows(h!, "employee.grant.request.approve", [
        d3.requests[0],
      ]),
    ).toBe(1);

    // 其余 2 条：request approved + 各 1 个 active grant。
    for (const [offset, requestId] of d3.requests.slice(1).entries()) {
      const row = await readRequestRow(h!, requestId);
      expect(row).toMatchObject({
        status: "approved",
        grantId: successGrantIds[offset],
      });
      const grants = await readGrantRows(
        h!,
        d3.employees[offset + 1],
        USER_A.id,
      );
      expect(grants).toHaveLength(1);
      expect(grants[0]).toMatchObject({
        id: successGrantIds[offset],
        status: "active",
        userId: USER_A.id,
      });
      expect(
        await countAuditRows(h!, "employee.grant.request.approve", [requestId]),
      ).toBe(1);
    }

    // 3 条全部 approved，grant 总数恰为 3（先处理项没有新增）。
    expect(
      await countRows(
        h!,
        "employee_grant_request",
        `"id"::text = ANY($1::text[]) AND "status" = 'approved'`,
        [d3.requests],
      ),
    ).toBe(3);
    let totalGrants = 0;
    for (const employeeId of d3.employees) {
      totalGrants += (await readGrantRows(h!, employeeId, USER_A.id)).length;
    }
    expect(totalGrants).toBe(3);
  });

  it("D4 批量拒绝 2 条 pending：2 成功、无 grant、2 条 reject 审计", async () => {
    for (const suffix of ["甲", "乙"]) {
      const seeded = await seedEmployeeWithTitle(h!, {
        name: `D4-审批员工${suffix}`,
        title: "内容审核员",
        capabilitySet: ["notify.send"],
      });
      d4.employees.push(seeded.employeeId);
    }
    for (const [index, employeeId] of d4.employees.entries()) {
      const created = await applyAccess(USER_A.id, employeeId, {
        reason: `D4 申请 ${index + 1}`,
      }).expect(201);
      d4.requests.push(created.body.id);
    }

    const res = await batchReject(d4.requests, "D4 批量拒绝").expect(200);
    expect(res.body.requested).toBe(2);
    expect(res.body.failed).toEqual([]);
    expect(res.body.succeeded).toHaveLength(2);
    expect(
      res.body.succeeded.map((row: Record<string, any>) => row.id),
    ).toEqual(d4.requests);
    for (const row of res.body.succeeded as Record<string, any>[]) {
      expect(row.status).toBe("rejected");
      expect(row.grantId).toBeUndefined();
    }

    for (const requestId of d4.requests) {
      const row = await readRequestRow(h!, requestId);
      expect(row).toMatchObject({
        status: "rejected",
        decidedBy: ADMIN_USER.username,
        decisionNote: "D4 批量拒绝",
        grantId: null,
      });
      expect(row?.decidedAt).toBeTruthy();
    }
    expect(
      await countRows(
        h!,
        "employee_grant",
        `"employee_id"::text = ANY($1::text[]) AND "user_id" = $2`,
        [d4.employees, USER_A.id],
      ),
    ).toBe(0);

    const audits = await readAuditRows(
      h!,
      "employee.grant.request.reject",
      d4.requests,
    );
    expect(audits).toHaveLength(2);
    expect(audits.map((row) => row.resourceId).sort()).toEqual(
      [...d4.requests].sort(),
    );
    for (const audit of audits) {
      const index = d4.requests.indexOf(audit.resourceId!);
      expect(audit).toMatchObject({
        userId: ADMIN_USER.id,
        username: ADMIN_USER.username,
        resource: "employee_grant_request",
        result: "success",
      });
      expect(audit.detail).toMatchObject({
        requestId: audit.resourceId,
        employeeId: d4.employees[index],
        userId: USER_A.id,
        note: "D4 批量拒绝",
        decidedBy: ADMIN_USER.username,
      });
      expect(audit.detail?.grantId ?? null).toBeNull();
    }
    expect(await countAuditRows(h!, "employee.grant.request.reject")).toBe(2);
  });

  it("D5 保护：DTO 400 VALIDATION_FAILED、非 ADMIN 403、不存在 id failed 且其它继续成功", async () => {
    const totals = {
      requests: await countRows(h!, "employee_grant_request", `1 = 1`, []),
      grants: await countRows(h!, "employee_grant", `1 = 1`, []),
      audits: await countRows(h!, "audit_logs", `1 = 1`, []),
    };
    const duplicate = randomUUID();
    const invalidBodies: { name: string; ids: string[] }[] = [
      { name: "空 ids", ids: [] },
      {
        name: "51 ids",
        ids: Array.from({ length: 51 }, () => randomUUID()),
      },
      { name: "重复 id", ids: [duplicate, duplicate] },
      { name: "非法 uuid", ids: ["not-a-uuid"] },
    ];
    for (const item of invalidBodies) {
      const res = await batchApprove(item.ids).expect(400);
      expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    }
    const emptyReject = await batchReject([]).expect(400);
    expect(emptyReject.body.errorCode).toBe("VALIDATION_FAILED");

    // 无效请求零副作用。
    expect(await countRows(h!, "employee_grant_request", `1 = 1`, [])).toBe(
      totals.requests,
    );
    expect(await countRows(h!, "employee_grant", `1 = 1`, [])).toBe(
      totals.grants,
    );
    expect(await countRows(h!, "audit_logs", `1 = 1`, [])).toBe(totals.audits);

    // 非 ADMIN：批批准/批拒绝都 403（RolesGuard，先于 body 校验）。
    await postBatch(USER_A.id, "batch-approve", [randomUUID()]).expect(403);
    await postBatch(USER_A.id, "batch-reject", [randomUUID()]).expect(403);

    // 不存在 id 与合法 pending 混批：失败项回报 NOT_FOUND，其它项继续成功。
    const seeded = await seedEmployeeWithTitle(h!, {
      name: "D5-审批员工",
      title: "测试专员",
      capabilitySet: ["report.daily"],
    });
    d5.employee = seeded.employeeId;
    const created = await applyAccess(USER_A.id, d5.employee, {
      reason: "D5 混合批次",
    }).expect(201);
    d5.request = created.body.id;
    d5.missing = randomUUID();

    const res = await batchApprove(
      [d5.missing, d5.request],
      "D5 混合批次",
    ).expect(200);
    expect(res.body.requested).toBe(2);
    expect(res.body.succeeded).toHaveLength(1);
    expect(res.body.succeeded[0]).toMatchObject({
      id: d5.request,
      status: "approved",
    });
    expect(res.body.failed).toEqual([
      { id: d5.missing, errorCode: "EMPLOYEE_GRANT_REQUEST_NOT_FOUND" },
    ]);

    const grantId = res.body.succeeded[0].grantId as string;
    expect(grantId).toBeTruthy();
    const grants = await readGrantRows(h!, d5.employee, USER_A.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ id: grantId, status: "active" });
    expect(await readRequestRow(h!, d5.request)).toMatchObject({
      status: "approved",
      grantId,
    });
    expect(
      await countRows(h!, "employee_grant_request", `"id"::text = $1`, [
        d5.missing,
      ]),
    ).toBe(0);
    expect(
      await countAuditRows(h!, "employee.grant.request.approve", [d5.missing]),
    ).toBe(0);
    expect(
      await countAuditRows(h!, "employee.grant.request.approve", [d5.request]),
    ).toBe(1);
  });
});
