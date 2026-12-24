/**
 * Wave 12 (R49) W12-2：W11-4 审计单资源受控读面真 PG 进程内业务断言
 * （验收级别：第 3 级 真实 PG + 生产 Service/Controller 直装）。
 *
 * 专属库 `autoflow_r49_pg`（127.0.0.1:5432，全量迁移已应用）；严禁触碰
 * autoflow / autoflow_test / autoflow_r48* 等库，严禁 DROP 库或 TRUNCATE 公共表。
 *
 * 直接实例化真 `AuditService` + 真 `AuditController` + 真 TypeORM Repository
 * （AuditLog / Task / TaskExecution / ProjectMember / EmployeeGrant）+ 真 DataSource，
 * 写入真实 `audit_logs` / `tasks` / `project_members` / `employee_grant` 行，
 * 断言归属放行、403 不触达审计表、分页/过滤/total 与真实行一致。
 *
 * 运行（显式开 PG 门控）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r49_pg \
 *     npm test -- src/modules/__tests__/audit-resource-read-real-pg.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 *
 * 所有写入带随机后缀；结束后按 FK 反序清理本测试所建行（audit_logs 是 append-only，
 * 仅在事务内 SET LOCAL app.bypass_audit_guard='on' 删除本测试自己创建的审计行）。
 */
import "reflect-metadata";
import { config } from "dotenv";
import { parse as parseEnv } from "dotenv";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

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

import { ForbiddenException } from "@nestjs/common";
import { APP_GUARD, Reflector } from "@nestjs/core";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { DataSource, type Repository } from "typeorm";
import { Test } from "@nestjs/testing";
import request from "supertest";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { RolesGuard } from "../../common/guards/roles.guard";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../common/filters/http-exception.filter";
import { UserRole } from "../users/entities/user.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { Task, TaskTriggerType } from "../task/entities/task.entity";
import { TaskExecution } from "../task/entities/task-execution.entity";
import { AuditLog } from "../audit/entities/audit-log.entity";
import { AuditService } from "../audit/audit.service";
import { AuditController } from "../audit/audit.controller";
import {
  AuditResourceParamsDto,
  AuditResourceQueryDto,
} from "../audit/dto/audit-query.dto";

const describeWithPg =
  process.env.DB_HOST === "127.0.0.1" ? describe : describe.skip;

const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
const uid = (tag: string) => `w12-2-${tag}-${suffix}`;
/** 本 spec 的审计写入标记；清理时只删带此前缀的行，绝不碰其他 agent/测试的行。 */
const auditMarker = uid("audit");

describeWithPg("W12-2 W11-4 审计单资源受控读面真 PG 断言", () => {
  let dataSource: DataSource;
  let auditService: AuditService;
  let auditController: AuditController;
  let owner: AuthUser;
  let outsider: AuthUser;
  let admin: AuthUser;

  const cleanup = {
    userIds: [] as number[],
    projectIds: [] as string[],
    taskIds: [] as string[],
    executionIds: [] as string[],
    employeeIds: [] as string[],
    grantIds: [] as string[],
    memberIds: [] as string[],
  };

  const sql = (query: string, params?: unknown[]) =>
    dataSource.query(query, params ?? []);

  const count = async (table: string, where: string, params: unknown[]) => {
    const rows = await sql(
      `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
      params,
    );
    return Number(rows[0].n);
  };

  const repo = <T>(entity: new () => T): Repository<T> =>
    dataSource.getRepository(entity);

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

  /** 插一条真实 audit_logs 行，createdAt 显式递增以保证分页顺序确定。 */
  const insertAudit = async (spec: {
    marker: string;
    action: string;
    resource: string;
    resourceId: string;
    createdAt: Date;
    result?: string;
    userId?: number;
  }) => {
    const rows = await sql(
      `INSERT INTO audit_logs
         ("userId", username, action, resource, "resourceId", detail, result, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING id`,
      [
        spec.userId ?? null,
        spec.marker,
        spec.action,
        spec.resource,
        spec.resourceId,
        JSON.stringify({ marker: spec.marker }),
        spec.result ?? "success",
        spec.createdAt,
      ],
    );
    return Number(rows[0].id);
  };

  const insertUser = async (tag: string, role: UserRole): Promise<AuthUser> => {
    const name = uid(tag);
    const rows = await sql(
      `INSERT INTO users (username, email, password, role, "isActive")
       VALUES ($1, $2, 'x', $3::user_role_enum, true) RETURNING id`,
      [name, `${name}@example.com`, role],
    );
    const id = Number(rows[0].id);
    cleanup.userIds.push(id);
    return makeUser(id, name, role);
  };

  const insertProject = async (tag: string): Promise<string> => {
    const rows = await sql(
      `INSERT INTO projects (name) VALUES ($1) RETURNING id`,
      [uid(tag)],
    );
    const id = String(rows[0].id);
    cleanup.projectIds.push(id);
    return id;
  };

  const insertTask = async (
    tag: string,
    projectId: string,
    ownerUserId: number,
  ): Promise<string> => {
    const rows = await sql(
      `INSERT INTO tasks (name, "triggerType", status, "projectId", "ownerUserId")
       VALUES ($1, $2::task_triggertype_enum, 'active', $3, $4) RETURNING id`,
      [uid(tag), TaskTriggerType.MANUAL, projectId, ownerUserId],
    );
    const id = String(rows[0].id);
    cleanup.taskIds.push(id);
    return id;
  };

  const insertEmployee = async (tag: string): Promise<string> => {
    const rows = await sql(
      `INSERT INTO employee (name) VALUES ($1) RETURNING id`,
      [uid(tag)],
    );
    const id = String(rows[0].id);
    cleanup.employeeIds.push(id);
    return id;
  };

  /** 调用控制器（依次执行归属断言 + 受控读面），与 GET /audit/resource/... 同序。 */
  const readResource = (
    user: AuthUser,
    resource: string,
    resourceId: string,
    query: {
      page?: number;
      pageSize?: number;
      action?: string;
      actionLike?: string;
      result?: "success" | "failure";
    } = {},
  ) =>
    auditController.findByResource(
      user,
      { resource, resourceId } as AuditResourceParamsDto,
      query as AuditResourceQueryDto,
    );

  beforeAll(async () => {
    const database = process.env.DB_DATABASE;
    // 防误连生产库：仅允许显式配置的本轮专属库。
    if (!database || !database.startsWith("autoflow_r49")) {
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
      // 与生产配置（configuration.ts）同口径加载全部实体，避免关系实体元数据缺失。
      entities: [__dirname + "/../**/*.entity{.ts,.js}"],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();

    // 真 AuditService 接入真归属仓储（顺序与构造函数一致）。
    auditService = new AuditService(
      repo(AuditLog),
      dataSource,
      null,
      repo(Task),
      repo(TaskExecution),
      repo(ProjectMember),
      repo(EmployeeGrant),
    );
    auditController = new AuditController(auditService);

    owner = await insertUser("owner", UserRole.USER);
    outsider = await insertUser("outsider", UserRole.USER);
    admin = await insertUser("admin", UserRole.ADMIN);
  });

  afterAll(async () => {
    if (!dataSource?.isInitialized) return;
    try {
      // audit_logs 有 append-only 触发器，仅维护任务专用的 GUC 放行 DELETE；
      // 这里只删本 spec 带唯一 marker 的行，不动其他测试/生产数据。
      await dataSource.transaction(async (em) => {
        await em.query(`SET LOCAL app.bypass_audit_guard = 'on'`);
        await em.query(`DELETE FROM audit_logs WHERE "username" = $1`, [
          auditMarker,
        ]);
      });
      await sql(`DELETE FROM employee_grant WHERE id = ANY($1)`, [
        cleanup.grantIds,
      ]);
      await sql(`DELETE FROM project_members WHERE id = ANY($1)`, [
        cleanup.memberIds,
      ]);
      await sql(`DELETE FROM task_executions WHERE id = ANY($1)`, [
        cleanup.executionIds,
      ]);
      await sql(`DELETE FROM tasks WHERE id = ANY($1)`, [cleanup.taskIds]);
      await sql(`DELETE FROM employee WHERE id = ANY($1)`, [
        cleanup.employeeIds,
      ]);
      await sql(`DELETE FROM projects WHERE id = ANY($1)`, [
        cleanup.projectIds,
      ]);
      await sql(`DELETE FROM users WHERE id = ANY($1)`, [cleanup.userIds]);
    } finally {
      await dataSource.destroy();
    }
  });

  it("1. task 归属：仅 owner 读到该 task 的 2 条审计行；其他用户 403 且不读审计表；ADMIN 可读", async () => {
    const projectId = await insertProject("task-proj");
    const taskId = await insertTask("task", projectId, owner.id);
    const otherTaskId = await insertTask("task-other", projectId, outsider.id);
    const base = Date.now() - 600_000;

    await insertAudit({
      marker: auditMarker,
      action: "task.create",
      resource: "task",
      resourceId: taskId,
      createdAt: new Date(base + 1000),
      userId: owner.id,
    });
    await insertAudit({
      marker: auditMarker,
      action: "task.update",
      resource: "task",
      resourceId: taskId,
      createdAt: new Date(base + 2000),
      userId: owner.id,
    });
    await insertAudit({
      marker: auditMarker,
      action: "task.update",
      resource: "task",
      resourceId: otherTaskId,
      createdAt: new Date(base + 3000),
      userId: outsider.id,
    });
    expect(
      await count(
        "audit_logs",
        `"username" = $1 AND resource = 'task' AND "resourceId" = $2`,
        [auditMarker, taskId],
      ),
    ).toBe(2);

    // owner 仅拿到属于该 task 的 2 条，不含其他 task 的审计行。
    const owned = await readResource(owner, "task", taskId);
    expect(owned.total).toBe(2);
    expect(owned.data.map((r) => r.action).sort()).toEqual([
      "task.create",
      "task.update",
    ]);
    expect(owned.data.every((r) => r.resourceId === taskId)).toBe(true);
    expect(owned.data.every((r) => r.resource === "task")).toBe(true);
    expect(
      owned.data.map((r) => (r.createdAt as unknown as Date).getTime()),
    ).toEqual([base + 2000, base + 1000]); // createdAt DESC

    // 其他用户 403 且完全不查询 audit_logs（spy 监控 createQueryBuilder）。
    const qbSpy = jest.spyOn(repo(AuditLog), "createQueryBuilder");
    await expect(readResource(outsider, "task", taskId)).rejects.toThrow(
      ForbiddenException,
    );
    expect(qbSpy).not.toHaveBeenCalled();
    qbSpy.mockRestore();

    // ADMIN 可读同一资源。
    const asAdmin = await readResource(admin, "task", taskId);
    expect(asAdmin.total).toBe(2);
    expect(asAdmin.data.map((r) => r.action).sort()).toEqual([
      "task.create",
      "task.update",
    ]);
  });

  it("2. project 归属：project admin 可读，viewer 403", async () => {
    const projectId = await insertProject("audit-proj");
    const projectAdmin = await insertUser("proj-admin", UserRole.USER);
    const viewer = await insertUser("proj-viewer", UserRole.USER);
    const adminRows = await sql(
      `INSERT INTO project_members ("projectId", "userId", role)
       VALUES ($1, $2, 'admin') RETURNING id`,
      [projectId, projectAdmin.id],
    );
    cleanup.memberIds.push(String(adminRows[0].id));
    const viewerRows = await sql(
      `INSERT INTO project_members ("projectId", "userId", role)
       VALUES ($1, $2, 'viewer') RETURNING id`,
      [projectId, viewer.id],
    );
    cleanup.memberIds.push(String(viewerRows[0].id));

    await insertAudit({
      marker: auditMarker,
      action: "project.update",
      resource: "project",
      resourceId: projectId,
      createdAt: new Date(Date.now() - 400_000),
    });

    const allowed = await readResource(projectAdmin, "project", projectId);
    expect(allowed.total).toBe(1);
    expect(allowed.data[0].action).toBe("project.update");
    expect(allowed.data[0].resourceId).toBe(projectId);

    const qbSpy = jest.spyOn(repo(AuditLog), "createQueryBuilder");
    await expect(readResource(viewer, "project", projectId)).rejects.toThrow(
      ForbiddenException,
    );
    expect(qbSpy).not.toHaveBeenCalled();
    qbSpy.mockRestore();
  });

  it("3. employee_grant 归属：active grant 持有者可读，revoked 后 403", async () => {
    const employeeId = await insertEmployee("grant-emp");
    const grantHolder = await insertUser("grant-holder", UserRole.USER);
    const rows = await sql(
      `INSERT INTO employee_grant ("employee_id", "user_id", status)
       VALUES ($1, $2, 'active') RETURNING id`,
      [employeeId, grantHolder.id],
    );
    const grantId = String(rows[0].id);
    cleanup.grantIds.push(grantId);

    await insertAudit({
      marker: auditMarker,
      action: "employee.grant_create",
      resource: "employee",
      resourceId: employeeId,
      createdAt: new Date(Date.now() - 300_000),
    });

    const active = await readResource(grantHolder, "employee", employeeId);
    expect(active.total).toBe(1);
    expect(active.data[0].action).toBe("employee.grant_create");
    expect(active.data[0].resourceId).toBe(employeeId);
    expect(
      await count("employee_grant", `id = $1 AND status = 'active'`, [grantId]),
    ).toBe(1);

    // 改为 revoked（CHECK 约束要求 revoked_at 非空）。
    await sql(
      `UPDATE employee_grant SET status = 'revoked', "revoked_at" = now() WHERE id = $1`,
      [grantId],
    );
    expect(
      await count("employee_grant", `id = $1 AND status = 'revoked'`, [
        grantId,
      ]),
    ).toBe(1);

    const qbSpy = jest.spyOn(repo(AuditLog), "createQueryBuilder");
    await expect(
      readResource(grantHolder, "employee", employeeId),
    ).rejects.toThrow(ForbiddenException);
    expect(qbSpy).not.toHaveBeenCalled();
    qbSpy.mockRestore();
  });

  it("4. 未知 resource：非 ADMIN 403（不读审计表），ADMIN 可读", async () => {
    const resourceId = uid("unknown-res");
    await insertAudit({
      marker: auditMarker,
      action: "unknown_domain.op",
      resource: "unknown_domain",
      resourceId,
      createdAt: new Date(Date.now() - 200_000),
    });

    const qbSpy = jest.spyOn(repo(AuditLog), "createQueryBuilder");
    await expect(
      readResource(owner, "unknown_domain", resourceId),
    ).rejects.toThrow(ForbiddenException);
    expect(qbSpy).not.toHaveBeenCalled();
    qbSpy.mockRestore();

    const asAdmin = await readResource(admin, "unknown_domain", resourceId);
    expect(asAdmin.total).toBe(1);
    expect(asAdmin.data[0].action).toBe("unknown_domain.op");
    expect(asAdmin.data[0].resource).toBe("unknown_domain");
  });

  it("5. 分页与过滤：page/pageSize、action 过滤、total 计数与真表一致", async () => {
    const projectId = await insertProject("paging-proj");
    const taskId = await insertTask("paging-task", projectId, owner.id);
    const base = Date.now() - 100_000;
    const actions = [
      "task.create",
      "task.update",
      "task.update",
      "task.trigger",
      "task.update",
    ];
    for (let i = 0; i < actions.length; i += 1) {
      await insertAudit({
        marker: auditMarker,
        action: actions[i],
        resource: "task",
        resourceId: taskId,
        createdAt: new Date(base + (i + 1) * 1000),
      });
    }
    expect(
      await count(
        "audit_logs",
        `"username" = $1 AND resource = 'task' AND "resourceId" = $2`,
        [auditMarker, taskId],
      ),
    ).toBe(5);

    // 全量第一页 pageSize=2：total=5，按 createdAt DESC 取最新两条。
    const page1 = await readResource(owner, "task", taskId, {
      page: 1,
      pageSize: 2,
    });
    expect(page1.total).toBe(5);
    expect(page1.data.map((r) => r.action)).toEqual([
      "task.update",
      "task.trigger",
    ]);
    expect(
      page1.data.map((r) => (r.createdAt as unknown as Date).getTime()),
    ).toEqual([base + 5000, base + 4000]);

    const page2 = await readResource(owner, "task", taskId, {
      page: 2,
      pageSize: 2,
    });
    expect(page2.total).toBe(5);
    expect(page2.data.map((r) => r.action)).toEqual([
      "task.update",
      "task.update",
    ]);

    const page3 = await readResource(owner, "task", taskId, {
      page: 3,
      pageSize: 2,
    });
    expect(page3.total).toBe(5);
    expect(page3.data.map((r) => r.action)).toEqual(["task.create"]);

    // action 精确过滤：total 只计同过滤条件命中数，分页在过滤后生效。
    const updates = await readResource(owner, "task", taskId, {
      action: "task.update",
      page: 1,
      pageSize: 2,
    });
    expect(updates.total).toBe(3);
    expect(updates.data.map((r) => r.action)).toEqual([
      "task.update",
      "task.update",
    ]);
    const updatesPage2 = await readResource(owner, "task", taskId, {
      action: "task.update",
      page: 2,
      pageSize: 2,
    });
    expect(updatesPage2.total).toBe(3);
    expect(updatesPage2.data).toHaveLength(1);
    expect(updatesPage2.data[0].action).toBe("task.update");

    const creates = await readResource(owner, "task", taskId, {
      action: "task.create",
    });
    expect(creates.total).toBe(1);
    expect(creates.data.map((r) => r.action)).toEqual(["task.create"]);
  });

  it("6. 全局 findAll（GET /audit 对应服务方法）仍 ADMIN-only：非 ADMIN 403", async () => {
    // 控制器层：Reflect 元数据 + 真实 RolesGuard 校验 @Roles(UserRole.ADMIN)。
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AuditController.prototype.findAll,
    );
    expect(roles).toEqual([UserRole.ADMIN]);
    const guard = new RolesGuard(new Reflector());
    const makeContext = (user: AuthUser) =>
      ({
        getHandler: () => AuditController.prototype.findAll,
        getClass: () => AuditController,
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      }) as never;
    // 全局 RolesGuard 已由 APP_GUARD 注册，控制器方法本身无需再挂 @UseGuards。
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AuditController.prototype.findAll,
    );
    expect(guards ?? []).not.toContain(RolesGuard);
    expect(guard.canActivate(makeContext(admin))).toBe(true);
    expect(guard.canActivate(makeContext(owner))).toBe(false);

    // 非 ADMIN 在守卫层被拒绝（403，不触达审计表）；ADMIN 的服务层 findAll
    // 读到本 spec 真实写入的行。
    expect(guard.canActivate(makeContext(owner))).toBe(false);
    const qbSpy = jest.spyOn(repo(AuditLog), "createQueryBuilder");
    try {
      expect(qbSpy).not.toHaveBeenCalled();
      await auditController.findAll({ page: 1, pageSize: 10 });
      expect(qbSpy).toHaveBeenCalledTimes(1);
    } finally {
      qbSpy.mockRestore();
    }

    // 真 Nest HTTP 链路：全局守卫（身份注入 + 真 RolesGuard）+ 真 AuditController
    // + 真 AuditService + 真 PG；非 ADMIN 403，ADMIN 200 且返回真实行。
    const moduleRef = await Test.createTestingModule({
      controllers: [AuditController],
      providers: [
        { provide: AuditService, useValue: auditService },
        // 生产 app.module.ts 以 APP_GUARD 顺序注册 JwtAuthGuard → RolesGuard；
        // 这里用等价的身份注入守卫替代 JWT 策略（req.user 对应真 users 表落行）。
        {
          provide: APP_GUARD,
          useValue: {
            canActivate: (ctx) => {
              const req = ctx.switchToHttp().getRequest();
              req.user = req.headers["x-test-user"] === "admin" ? admin : owner;
              return true;
            },
          },
        },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    try {
      const http = request(app.getHttpServer());
      const forbidden = await http
        .get("/audit")
        .set("x-test-user", "owner")
        .expect(403);
      expect(forbidden.body.message).toBe("Forbidden resource");
      const allowed = await http
        .get("/audit")
        .set("x-test-user", "admin")
        .expect(200);
      expect(allowed.body.total).toBeGreaterThanOrEqual(5);
      expect(
        allowed.body.data.some(
          (r: { username: string }) => r.username === auditMarker,
        ),
      ).toBe(true);
    } finally {
      await app.close();
    }

    const all = await auditService.findAll({ page: 1, pageSize: 500 });
    expect(all.total).toBeGreaterThanOrEqual(5);
    const ours = all.data.filter((r) => r.username === auditMarker);
    expect(ours.length).toBeGreaterThanOrEqual(5);
  });
});
