import { PATH_METADATA } from "@nestjs/common/constants";

import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeDeskDayService } from "../employee-desk-day.service";
import type { EmployeeDeskService } from "../employee-desk.service";

/**
 * Wave 63 · 员工的一天 单测（内存替身 DataSource，按 SQL 标记路由）。
 * 证明：完整成功形状、区块降级、403/404 权限口径、非 ADMIN approvals 恒 0、
 * 快捷入口 fail-closed、控制器路由注册。不证明真实 PG 执行。
 */

const EMP = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-29T10:30:00.000Z");
const USER: AuthUser = {
  id: 7,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  ...USER,
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
};

interface FakeOptions {
  employeeMissing?: boolean;
  hasGrant?: boolean;
  throwMarkers?: string[];
  replyThrows?: boolean;
  userGrantThrows?: boolean;
  userGrantMissing?: boolean;
}

function makeService(opts: FakeOptions = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const markers = opts.throwMarkers ?? [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (markers.some((m) => sql.includes(m)))
      throw new Error(`boom:${sql.slice(0, 30)}`);
    if (sql.includes('FROM "employee" WHERE "id" = $1 LIMIT 1')) {
      return opts.employeeMissing
        ? []
        : [
            {
              id: EMP,
              name: "小美",
              title: "财务",
              status: "published",
              grade: "L1",
              projectId: null,
            },
          ];
    }
    if (sql.includes('FROM "employee_shift_rosters"')) {
      return [
        {
          id: "s-active",
          name: "早班",
          timezone: "UTC",
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startMinute: 600,
          endMinute: 720,
        },
        {
          id: "s-next",
          name: "晚班",
          timezone: "UTC",
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startMinute: 900,
          endMinute: 1020,
        },
      ];
    }
    if (sql.includes('FROM "employee_duty_charters"')) return [{ n: 1 }];
    if (sql.includes('FROM "work_item"') && sql.includes("COUNT(*) FILTER")) {
      return [{ open: 3, dueSoon: 1, overdue: 1 }];
    }
    if (sql.includes('FROM "work_item" w')) {
      return [
        {
          id: "w1",
          title: "月报",
          status: "running",
          dueAt: new Date("2026-12-29T12:00:00.000Z"),
          priority: 2,
        },
      ];
    }
    if (sql.includes("WITH items AS")) {
      return [
        {
          source: "agent_approval",
          id: "apr-1",
          title: "deploy_application",
          status: "pending",
          createdAt: new Date("2026-12-29T09:00:00.000Z"),
          totalCount: 2,
        },
        {
          source: "employee_decision",
          id: "dec-1",
          title: "选哪个方案",
          status: "proposed",
          createdAt: new Date("2026-12-29T08:00:00.000Z"),
          totalCount: 2,
        },
      ];
    }
    if (sql.includes('FROM "employee_delivery_replies"')) {
      if (opts.replyThrows)
        throw new Error("relation employee_delivery_replies does not exist");
      return [
        {
          id: "r1",
          title: "交付A",
          deliveryStatus: "delivered",
          summary: "完成",
          createdAt: new Date("2026-12-29T08:00:00.000Z"),
        },
      ];
    }
    if (sql.includes('FROM "agent_turn_deliverables"')) {
      return [
        {
          id: "d1",
          title: "report.md",
          deliveryStatus: "delivered",
          summary: "out/report.md",
          createdAt: new Date("2026-12-29T09:30:00.000Z"),
        },
      ];
    }
    if (sql.includes('JOIN "employee" e ON e."current_version_id" = v."id"')) {
      return [{ capabilitySet: ["search", "deploy"] }];
    }
    if (
      sql.includes('FROM "employee_grant"') &&
      sql.includes('"user_id" = $2') &&
      sql.includes('"capability_subset" AS "capabilitySubset"')
    ) {
      if (opts.userGrantThrows) throw new Error("user grant boom");
      return opts.userGrantMissing ? [] : [{ capabilitySubset: [] }];
    }
    if (
      sql.includes('FROM "employee_grant"') &&
      sql.includes("\"principal_kind\" = 'user'")
    ) {
      return opts.hasGrant === false ? [] : [{ "?column?": 1 }];
    }
    if (
      sql.includes('FROM "employee_grant"') &&
      sql.includes('"capability_subset" AS "capabilitySubset"')
    ) {
      return [{ capabilitySubset: ["search"] }];
    }
    if (sql.includes('FROM "capabilities"')) {
      return [{ key: "search" }, { key: "deploy" }];
    }
    if (sql.includes('FROM "employee_env_bindings" b')) {
      return [
        {
          envKey: "API_KEY",
          credentialId: "c1",
          credId: "c1",
          revokedAt: null,
          expiresAt: null,
          refreshState: "none",
        },
        {
          envKey: "OLD_KEY",
          credentialId: "c2",
          credId: null,
          revokedAt: null,
          expiresAt: null,
          refreshState: null,
        },
      ];
    }
    if (sql.includes('FROM "employee_cost_event"')) {
      return [{ todayRu: "1.25", monthRu: "9.5" }];
    }
    return [];
  });
  const dataSource = { query } as unknown as import("typeorm").DataSource;
  return { service: new EmployeeDeskDayService(dataSource), calls, query };
}

describe("EmployeeDeskDayService", () => {
  it("完整成功形状（非 ADMIN + 有效 grant）：聚合各区块，approvals 恒 0/空", async () => {
    const { service, calls } = makeService({ hasGrant: true });
    const day = await service.getDay(EMP, USER, NOW);
    expect(day.employee).toEqual({
      id: EMP,
      name: "小美",
      title: "财务",
      status: "published",
      grade: "L1",
      projectId: null,
    });
    expect(day.presence.onDuty).toBe(true);
    expect(day.presence.shifts[0]).toMatchObject({
      id: "s-active",
      title: "早班",
      status: "active",
      startsAt: "2026-12-29T10:00:00.000Z",
      endsAt: "2026-12-29T12:00:00.000Z",
    });
    expect(day.presence.shifts[1]).toMatchObject({
      id: "s-next",
      status: "upcoming",
      startsAt: "2026-12-29T15:00:00.000Z",
    });
    expect(day.presence.nextShiftAt).toBe("2026-12-29T15:00:00.000Z");
    expect(day.workItems).toEqual({
      open: 3,
      dueSoon: 1,
      overdue: 1,
      recent: [
        {
          id: "w1",
          title: "月报",
          status: "running",
          dueAt: "2026-12-29T12:00:00.000Z",
          priority: 2,
        },
      ],
    });
    expect(day.approvals).toEqual({ pending: 0, recent: [] });
    expect(calls.some((c) => c.sql.includes("WITH items AS"))).toBe(false);
    expect(day.deliveries.map((d) => d.id)).toEqual(["d1", "r1"]);
    expect(day.capabilityHealth).toEqual({
      total: 2,
      ready: 1,
      missingGrants: ["deploy"],
      missingCredentials: ["OLD_KEY"],
    });
    expect(day.cost).toEqual({ todayUsd: 1.25, monthUsd: 9.5 });
    expect(day.quickActions).toEqual({
      startSession: true,
      proposeDelegation: true,
    });
    expect(day.degraded).toEqual([]);
  });

  it("ADMIN：approvals 聚合 pending 总数与 recent 前 5；无 grant 时 proposeDelegation 仍可", async () => {
    const { service } = makeService({ userGrantMissing: true });
    const day = await service.getDay(EMP, ADMIN, NOW);
    expect(day.approvals.pending).toBe(2);
    expect(day.approvals.recent.map((r) => r.id)).toEqual(["apr-1", "dec-1"]);
    expect(day.quickActions).toEqual({
      startSession: false,
      proposeDelegation: true,
    });
  });

  it("区块降级：presence 与 cost 读失败只降级这两个区块，其余完整", async () => {
    const { service } = makeService({
      hasGrant: true,
      throwMarkers: [
        'FROM "employee_duty_charters"',
        'FROM "employee_cost_event"',
      ],
    });
    const day = await service.getDay(EMP, USER, NOW);
    expect(day.degraded).toEqual(["presence", "cost"]);
    expect(day.presence).toEqual({
      onDuty: false,
      shifts: [],
      nextShiftAt: null,
    });
    expect(day.cost).toEqual({ todayUsd: null, monthUsd: null });
    expect(day.workItems.open).toBe(3);
    expect(day.capabilityHealth.total).toBe(2);
  });

  it("deliveries：回推表不可用只降级 deliveries，turn deliverables 仍返回", async () => {
    const { service } = makeService({ hasGrant: true, replyThrows: true });
    const day = await service.getDay(EMP, USER, NOW);
    expect(day.degraded).toEqual(["deliveries"]);
    expect(day.deliveries.map((d) => d.id)).toEqual(["d1"]);
  });

  it("quickActions fail-closed：授权查询抛错时两项均 false", async () => {
    const { service } = makeService({ hasGrant: true, userGrantThrows: true });
    const day = await service.getDay(EMP, USER, NOW);
    expect(day.quickActions).toEqual({
      startSession: false,
      proposeDelegation: false,
    });
  });

  it("员工不存在：404 EMPLOYEE_NOT_FOUND", async () => {
    const { service } = makeService({ employeeMissing: true });
    await expect(service.getDay(EMP, ADMIN, NOW)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
  });

  it("非 ADMIN 无有效 grant：按合同不可见 → 404 EMPLOYEE_NOT_FOUND，且不读各区块", async () => {
    const { service, calls } = makeService({ hasGrant: false });
    await expect(service.getDay(EMP, USER, NOW)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
    expect(calls.some((c) => c.sql.includes('FROM "work_item"'))).toBe(false);
  });

  it("控制器：GET :employeeId/day 路由注册并透传 employeeId 与当前用户", async () => {
    const day = { getDay: jest.fn(async () => ({ degraded: [] })) };
    const controller = new EmployeeDeskController(
      {} as unknown as EmployeeDeskService,
      undefined,
      undefined,
      undefined,
      day as unknown as EmployeeDeskDayService,
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.getDay,
      ),
    ).toBe(":employeeId/day");
    await controller.getDay(EMP, USER);
    expect(day.getDay).toHaveBeenCalledWith(EMP, USER);
  });
});
