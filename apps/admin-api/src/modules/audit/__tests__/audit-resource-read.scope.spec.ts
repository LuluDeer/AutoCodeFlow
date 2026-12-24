import "reflect-metadata";
import { ForbiddenException, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AuditController } from "../audit.controller";
import { AuditService } from "../audit.service";
import { DataSource } from "typeorm";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  AUDIT_RESOURCE_ID_PATTERN,
  AUDIT_SCOPED_RESOURCES,
  AuditResourceParamsDto,
  AuditResourceQueryDto,
} from "../dto/audit-query.dto";

/**
 * W11-4（参考库候选 #7）：审计读权限按单资源收敛。
 *
 * 验证口径：单测 / 内存替身（假仓储 + 假 QueryBuilder）—— 只证明归属判定分支、
 * 过滤装配与分页钳制逻辑成立；不证明真 PG 行数与 RBAC 守卫的 HTTP 链路。
 *
 * 统一拒绝口径：无权与资源不存在同形 → 403 ForbiddenException（固定文案，
 * 不带 resourceId、不区分"无归属"与"查无此行"），不泄露存在性。
 */
const UUID_TASK = "11111111-1111-4111-8111-111111111111";
const UUID_EXEC = "22222222-2222-4222-8222-222222222222";
const UUID_PROJECT = "33333333-3333-4333-8333-333333333333";
const UUID_EMPLOYEE = "44444444-4444-4444-8444-444444444444";

const USER_OWNER: AuthUser = {
  id: 7,
  username: "owner",
  email: "owner@local",
  role: UserRole.USER,
  isActive: true,
};
const USER_OTHER: AuthUser = {
  id: 8,
  username: "other",
  email: "other@local",
  role: UserRole.USER,
  isActive: true,
};
const USER_ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@local",
  role: UserRole.ADMIN,
  isActive: true,
};

/** 记录 andWhere 的 (sql, params) 序列，供精确过滤 / 分页断言。 */
interface MockQb {
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getMany: jest.Mock;
  getCount: jest.Mock;
  clone: jest.Mock;
  predicates: Array<[string, Record<string, unknown>]>;
  skipValue: number;
  takeValue: number;
  clones: MockQb[];
}

function makeQb(rows: unknown[] = [], total = 0): MockQb {
  const qb: MockQb = {
    predicates: [],
    clones: [],
    skipValue: 0,
    takeValue: 0,
    andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
      qb.predicates.push([sql, params ?? {}]);
      return qb;
    }),
    orderBy: jest.fn(() => qb),
    addOrderBy: jest.fn(() => qb),
    skip: jest.fn((n: number) => {
      qb.skipValue = n;
      return qb;
    }),
    take: jest.fn((n: number) => {
      qb.takeValue = n;
      return qb;
    }),
    getMany: jest.fn(async () => rows),
    getCount: jest.fn(async () => total),
    clone: jest.fn(() => {
      const cloned = makeQb(rows, total);
      qb.clones.push(cloned);
      return cloned;
    }),
  };
  return qb;
}

interface OwnershipFixtures {
  tasks: Array<{ id: string; ownerUserId: number | null }>;
  executions: Array<{ id: string; taskId: string }>;
  projectMembers: Array<{ projectId: string; userId: number; role: string }>;
  grants: Array<{ id: string; userId: number; status: string }>;
}

function makeHarness(
  fixture: OwnershipFixtures = {
    tasks: [{ id: UUID_TASK, ownerUserId: USER_OWNER.id }],
    executions: [{ id: UUID_EXEC, taskId: UUID_TASK }],
    projectMembers: [
      { projectId: UUID_PROJECT, userId: USER_OWNER.id, role: "admin" },
      { projectId: UUID_PROJECT, userId: USER_OTHER.id, role: "viewer" },
    ],
    grants: [{ id: "g-1", userId: USER_OWNER.id, status: "active" }],
  },
) {
  const rows = [{ id: 1, action: "task.trigger", resource: "task" }];
  const qb = makeQb(rows, 1);
  const auditRepo = {
    createQueryBuilder: jest.fn(() => qb),
  };

  const taskRepo = {
    findOne: jest.fn(
      async ({ where }: any) =>
        fixture.tasks.find((t) => t.id === where.id) ?? null,
    ),
  };
  const executionRepo = {
    findOne: jest.fn(
      async ({ where }: any) =>
        fixture.executions.find((e) => e.id === where.id) ?? null,
    ),
  };
  const projectMemberRepo = {
    findOne: jest.fn(
      async ({ where }: any) =>
        fixture.projectMembers.find(
          (m) => m.projectId === where.projectId && m.userId === where.userId,
        ) ?? null,
    ),
  };
  const employeeGrantRepo = {
    findOne: jest.fn(
      async ({ where }: any) =>
        fixture.grants.find(
          (g) => g.userId === where.userId && g.status === where.status,
        ) ?? null,
    ),
  };

  return {
    qb,
    rows,
    auditRepo,
    taskRepo,
    executionRepo,
    projectMemberRepo,
    employeeGrantRepo,
    service: new AuditService(
      auditRepo as any,
      { transaction: jest.fn() } as unknown as DataSource,
      null,
      taskRepo as any,
      executionRepo as any,
      projectMemberRepo as any,
      employeeGrantRepo as any,
    ),
  };
}

function denyExpectation(promise: Promise<unknown>): Promise<void> {
  return expect(promise).rejects.toThrow(ForbiddenException);
}

describe("W11-4 · GET /audit/resource/:resource/:resourceId 单资源受控读面", () => {
  describe("控制器契约与归口", () => {
    it("findByResource 不挂 @Roles(ADMIN)（登录用户可进归属校验），全局列表/导出/动作清单仍为 ADMIN-only", () => {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          AuditController.prototype.findByResource,
        ),
      ).toBeUndefined();
      for (const method of ["findAll", "exportCsv", "distinctActions"]) {
        expect(
          Reflect.getMetadata(
            ROLES_KEY,
            (AuditController.prototype as any)[method],
          ),
        ).toEqual([UserRole.ADMIN]);
      }
    });

    it("控制器先做归属校验再查审计表，并把精确 (resource, resourceId) + 分页/过滤参数交给服务", async () => {
      const svc = {
        assertCanReadResourceAudit: jest.fn(async () => undefined),
        findByResource: jest.fn(async () => ({ data: [], total: 0 })),
      };
      const module = await Test.createTestingModule({
        controllers: [AuditController],
        providers: [{ provide: AuditService, useValue: svc }],
      }).compile();
      const controller = module.get(AuditController);

      const result = await controller.findByResource(
        USER_OWNER,
        { resource: "task", resourceId: UUID_TASK },
        { page: 2, pageSize: 10, action: "task.trigger", result: "success" },
      );

      expect(svc.assertCanReadResourceAudit).toHaveBeenCalledWith(
        USER_OWNER,
        "task",
        UUID_TASK,
      );
      expect(svc.findByResource).toHaveBeenCalledWith("task", UUID_TASK, {
        page: 2,
        pageSize: 10,
        action: "task.trigger",
        actionLike: undefined,
        result: "success",
      });
      expect(result).toEqual({ data: [], total: 0 });
    });

    it("归属校验拒绝时控制器不调用 findByResource（不泄露存在性）", async () => {
      const svc = {
        assertCanReadResourceAudit: jest.fn(async () => {
          throw new ForbiddenException("审计资源不存在或无权访问");
        }),
        findByResource: jest.fn(),
      };
      const module = await Test.createTestingModule({
        controllers: [AuditController],
        providers: [{ provide: AuditService, useValue: svc }],
      }).compile();
      const controller = module.get(AuditController);

      await expect(
        controller.findByResource(
          USER_OTHER,
          { resource: "task", resourceId: UUID_TASK },
          {} as any,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(svc.findByResource).not.toHaveBeenCalled();
    });
  });

  describe("逐资源归属校验", () => {
    it("① task owner 可读自己的任务轨迹；task_execution 经 taskId 反查任务 owner", async () => {
      const h = makeHarness();
      await expect(
        h.service.assertCanReadResourceAudit(USER_OWNER, "task", UUID_TASK),
      ).resolves.toBeUndefined();
      await expect(
        h.service.assertCanReadResourceAudit(
          USER_OWNER,
          "task_execution",
          UUID_EXEC,
        ),
      ).resolves.toBeUndefined();
    });

    it("② 其他用户 / 无主任务 / 不存在的执行：一律 403 且文案一致（不泄露存在性）", async () => {
      const h = makeHarness({
        ...{
          tasks: [
            { id: UUID_TASK, ownerUserId: USER_OWNER.id },
            { id: "55555555-5555-4555-8555-555555555555", ownerUserId: null },
          ],
          executions: [{ id: UUID_EXEC, taskId: UUID_TASK }],
          projectMembers: [],
          grants: [],
        },
      });
      const errs: string[] = [];
      for (const [user, resource, id] of [
        [USER_OTHER, "task", UUID_TASK],
        [USER_OTHER, "task_execution", UUID_EXEC],
        [USER_OWNER, "task", "55555555-5555-4555-8555-555555555555"],
        [USER_OWNER, "task", "99999999-9999-4999-8999-999999999999"],
        [USER_OWNER, "task_execution", "99999999-9999-4999-8999-999999999999"],
      ] as Array<[AuthUser, string, string]>) {
        try {
          await h.service.assertCanReadResourceAudit(user, resource, id);
          throw new Error("should have denied");
        } catch (err) {
          expect(err).toBeInstanceOf(ForbiddenException);
          errs.push((err as Error).message);
          expect((err as Error).message).not.toContain(id);
        }
      }
      expect(new Set(errs).size).toBe(1);
      // 拒绝路径不得触碰审计表
      expect(h.auditRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("③ project admin / owner 可读本项目的 project 与 project_member 轨迹；viewer 403", async () => {
      const h = makeHarness({
        tasks: [],
        executions: [],
        projectMembers: [
          { projectId: UUID_PROJECT, userId: USER_OWNER.id, role: "admin" },
          { projectId: UUID_PROJECT, userId: USER_OTHER.id, role: "viewer" },
          {
            projectId: "66666666-6666-4666-8666-666666666666",
            userId: USER_OWNER.id,
            role: "owner",
          },
        ],
        grants: [],
      });
      await expect(
        h.service.assertCanReadResourceAudit(
          USER_OWNER,
          "project",
          UUID_PROJECT,
        ),
      ).resolves.toBeUndefined();
      await expect(
        h.service.assertCanReadResourceAudit(
          USER_OWNER,
          "project_member",
          UUID_PROJECT,
        ),
      ).resolves.toBeUndefined();
      await expect(
        h.service.assertCanReadResourceAudit(
          USER_OWNER,
          "project",
          "66666666-6666-4666-8666-666666666666",
        ),
      ).resolves.toBeUndefined();
      await denyExpectation(
        h.service.assertCanReadResourceAudit(
          USER_OTHER,
          "project_member",
          UUID_PROJECT,
        ),
      );
    });

    it("④ employee_grant status=active 持有者可读 employee / employee_grant / employee_grant_request；revoked 403", async () => {
      const h = makeHarness({
        tasks: [],
        executions: [],
        projectMembers: [],
        grants: [
          { id: "g-active", userId: USER_OWNER.id, status: "active" },
          { id: "g-revoked", userId: USER_OTHER.id, status: "revoked" },
        ],
      });
      for (const resource of [
        "employee",
        "employee_grant",
        "employee_grant_request",
      ]) {
        await expect(
          h.service.assertCanReadResourceAudit(
            USER_OWNER,
            resource,
            UUID_EMPLOYEE,
          ),
        ).resolves.toBeUndefined();
        await denyExpectation(
          h.service.assertCanReadResourceAudit(
            USER_OTHER,
            resource,
            UUID_EMPLOYEE,
          ),
        );
      }
    });

    it("⑤ 未知 resource 仅 ADMIN 可读（fail-closed，不猜归属）", async () => {
      const h = makeHarness();
      await expect(
        h.service.assertCanReadResourceAudit(USER_ADMIN, "config", "app.name"),
      ).resolves.toBeUndefined();
      await expect(
        h.service.assertCanReadResourceAudit(USER_ADMIN, "bogus", "12345"),
      ).resolves.toBeUndefined();
      await denyExpectation(
        h.service.assertCanReadResourceAudit(USER_OWNER, "config", "app.name"),
      );
      await denyExpectation(
        h.service.assertCanReadResourceAudit(USER_OWNER, "bogus", UUID_TASK),
      );
      // ADMIN 短路：不查任何归属表
      expect(h.taskRepo.findOne).not.toHaveBeenCalled();
      expect(h.projectMemberRepo.findOne).not.toHaveBeenCalled();
      expect(h.employeeGrantRepo.findOne).not.toHaveBeenCalled();
    });

    it("归属仓储缺席（极简装配）时非 ADMIN fail-closed，不误放行", async () => {
      const service = new AuditService(
        makeHarness().auditRepo as any,
        { transaction: jest.fn() } as unknown as DataSource,
      );
      await expect(
        service.assertCanReadResourceAudit(USER_OWNER, "task", UUID_TASK),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.assertCanReadResourceAudit(USER_ADMIN, "config", "app.name"),
      ).resolves.toBeUndefined();
    });
  });

  describe("精确过滤、分页与参数白名单", () => {
    it("⑥ 返回同 AuditLogListDto 信封 {data,total}，按 (resource,resourceId) 精确过滤 + 分页 + 可选过滤", async () => {
      const h = makeHarness();
      const result = await h.service.findByResource("task", UUID_TASK, {
        page: 2,
        pageSize: 5,
        action: "task.trigger",
        actionLike: undefined,
        result: "success",
      });

      expect(result).toEqual({ data: h.rows, total: 1 });
      expect(h.qb.skipValue).toBe(5);
      expect(h.qb.takeValue).toBe(5);
      const sqls = h.qb.predicates.map(([sql]) => sql);
      expect(sqls).toContain("log.resource = :resource");
      expect(sqls).toContain("log.resourceId = :resourceId");
      expect(sqls).toContain("log.action = :action");
      expect(sqls).toContain("log.result = :result");
      expect(
        h.qb.predicates.find(([s]) => s === "log.resource = :resource")?.[1],
      ).toEqual({
        resource: "task",
      });
      expect(
        h.qb.predicates.find(
          ([s]) => s === "log.resourceId = :resourceId",
        )?.[1],
      ).toEqual({ resourceId: UUID_TASK });
      // 确定性排序与 findAll 同口径
      expect(h.qb.orderBy).toHaveBeenCalledWith("log.createdAt", "DESC");
      expect(h.qb.addOrderBy).toHaveBeenCalledWith("log.id", "DESC");
      // 审计表只读：无写删；COUNT 走 clone（skip/take 之前）
      expect(h.qb.getMany).toHaveBeenCalled();
      expect(h.qb.clone).toHaveBeenCalledTimes(1);
      expect(h.qb.clones[0].getCount).toHaveBeenCalled();
      expect(h.qb.clones[0].skipValue).toBe(0);
      expect(h.qb.clones[0].takeValue).toBe(0);
    });

    it("分页钳制复用 clampPage*/（非法值安全回落，不产生负 OFFSET）", async () => {
      const h = makeHarness();
      await h.service.findByResource("task", UUID_TASK, {
        page: 0,
        pageSize: 9999,
      });
      expect(h.qb.skipValue).toBe(0);
      expect(h.qb.takeValue).toBe(100);
    });

    it("路径参数白名单：非法 resource / resourceId 一律 400（含 SQL 注入串）", async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      const validate = (value: object) =>
        pipe.transform(value, {
          type: "param",
          metatype: AuditResourceParamsDto,
        });

      await expect(
        validate({ resource: "task", resourceId: UUID_TASK }),
      ).resolves.toMatchObject({ resource: "task", resourceId: UUID_TASK });
      await expect(
        validate({ resource: "employee_grant_request", resourceId: "42" }),
      ).resolves.toMatchObject({
        resource: "employee_grant_request",
        resourceId: "42",
      });
      for (const bad of [
        { resource: "task", resourceId: "x' OR 1=1 --" },
        { resource: "task", resourceId: "../secret" },
        { resource: "task", resourceId: "a".repeat(101) },
        { resource: "TASK;DROP", resourceId: UUID_TASK },
        { resource: "", resourceId: UUID_TASK },
      ]) {
        await expect(validate(bad)).rejects.toThrow();
      }
      // 受控资源白名单与归属规则一致
      expect(AUDIT_SCOPED_RESOURCES).toEqual([
        "task",
        "task_execution",
        "project",
        "project_member",
        "employee",
        "employee_grant",
        "employee_grant_request",
      ]);
      expect(AUDIT_RESOURCE_ID_PATTERN.test("a-1")).toBe(true);
    });

    it("查询参数白名单：分页与 action/actionLike/result 通过，未知参数 400", async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      const validate = (value: object) =>
        pipe.transform(value, {
          type: "query",
          metatype: AuditResourceQueryDto,
        });

      await expect(
        validate({
          page: "2",
          pageSize: "5",
          action: "task.trigger",
          result: "failure",
        }),
      ).resolves.toMatchObject({
        page: 2,
        pageSize: 5,
        action: "task.trigger",
        result: "failure",
      });
      // 全局列表专属的过滤面不在受控读面（不开放跨用户 username/userId 探测）
      await expect(validate({ username: "admin" })).rejects.toThrow();
      await expect(validate({ result: "bogus" })).rejects.toThrow();
    });
  });
});
