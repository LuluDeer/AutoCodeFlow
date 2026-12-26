import { Global, Module, NotFoundException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { ErrorCode } from "../../../common/errors/error-codes";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  computeEffectiveRunningTasks,
  deriveEmployeePresenceState,
  EXECUTOR_HEARTBEAT_THRESHOLD_MS,
  isWithinHeartbeat,
} from "../presence.helpers";
import { PresenceController } from "../presence.controller";
import { PresenceModule } from "../presence.module";
import { PresenceService } from "../presence.service";

const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@local",
  role: UserRole.ADMIN,
  isActive: true,
};

const ALICE: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@local",
  role: UserRole.USER,
  isActive: true,
};

const NOW = new Date("2026-12-26T18:00:00.000Z");
const EMP_1 = "11111111-1111-4111-8111-111111111111";
const EMP_2 = "22222222-2222-4222-8222-222222222222";
const EMP_3 = "33333333-3333-4333-8333-333333333333";
const EXEC_1 = "aaaa1111-1111-4111-8111-111111111111";
const EXEC_2 = "aaaa2222-2222-4222-8222-222222222222";
const NODE_1 = "bbbb1111-1111-4111-8111-111111111111";
const SESS_1 = "cccc1111-1111-4111-8111-111111111111";
const SESS_2 = "cccc2222-2222-4222-8222-222222222222";

function makeMockDataSource(
  handler: (sql: string, params?: unknown[]) => Promise<unknown[]> | unknown[],
): DataSource {
  return {
    query: jest.fn(async (sql: string, params?: unknown[]) =>
      handler(sql, params),
    ),
  } as unknown as DataSource;
}

describe("presence.helpers", () => {
  it("evaluates 90s heartbeat boundary and reservedSlots deduction", () => {
    const nowMs = NOW.getTime();
    expect(
      isWithinHeartbeat(
        new Date(nowMs - EXECUTOR_HEARTBEAT_THRESHOLD_MS),
        nowMs,
      ),
    ).toBe(true);
    expect(
      isWithinHeartbeat(
        new Date(nowMs - EXECUTOR_HEARTBEAT_THRESHOLD_MS - 1),
        nowMs,
      ),
    ).toBe(false);
    expect(isWithinHeartbeat(null, nowMs)).toBe(false);

    expect(computeEffectiveRunningTasks(3, 1)).toBe(2);
    expect(computeEffectiveRunningTasks(1, 1)).toBe(0);
    expect(computeEffectiveRunningTasks(2, null)).toBe(2);
  });

  it("derives employee presence states by precedence", () => {
    expect(
      deriveEmployeePresenceState({
        employeeStatus: "archived",
        activeSessionCount: 1,
        waitingApprovalCount: 1,
        runningDutyCount: 0,
        enabledDutyCharterCount: 1,
        boundNodeOnline: true,
      }),
    ).toBe("offline");

    expect(
      deriveEmployeePresenceState({
        employeeStatus: "published",
        activeSessionCount: 2,
        waitingApprovalCount: 1,
        runningDutyCount: 1,
        enabledDutyCharterCount: 1,
        boundNodeOnline: true,
      }),
    ).toBe("waiting_approval");

    expect(
      deriveEmployeePresenceState({
        employeeStatus: "published",
        activeSessionCount: 1,
        waitingApprovalCount: 0,
        runningDutyCount: 0,
        enabledDutyCharterCount: 0,
        boundNodeOnline: false,
      }),
    ).toBe("busy");

    expect(
      deriveEmployeePresenceState({
        employeeStatus: "published",
        activeSessionCount: 0,
        waitingApprovalCount: 0,
        runningDutyCount: 0,
        enabledDutyCharterCount: 1,
        boundNodeOnline: false,
      }),
    ).toBe("offline");

    expect(
      deriveEmployeePresenceState({
        employeeStatus: "published",
        activeSessionCount: 0,
        waitingApprovalCount: 0,
        runningDutyCount: 0,
        enabledDutyCharterCount: 1,
        boundNodeOnline: null,
      }),
    ).toBe("on_duty");

    expect(
      deriveEmployeePresenceState({
        employeeStatus: "published",
        activeSessionCount: 0,
        waitingApprovalCount: 0,
        runningDutyCount: 0,
        enabledDutyCharterCount: 0,
        boundNodeOnline: null,
      }),
    ).toBe("idle");
  });
});

describe("PresenceService & PresenceModule", () => {
  it("wires cleanly as a standalone module via @InjectDataSource()", async () => {
    const ds = makeMockDataSource(() => []);

    @Global()
    @Module({
      providers: [{ provide: getDataSourceToken(), useValue: ds }],
      exports: [getDataSourceToken()],
    })
    class MockTypeOrmRootModule {}

    const mod = await Test.createTestingModule({
      imports: [MockTypeOrmRootModule, PresenceModule],
    }).compile();

    const controller = mod.get(PresenceController);
    const overview = await controller.getOverview(ADMIN);
    expect(overview.degraded).toBe(false);
    expect(overview.executors.total).toBe(0);
    expect(overview.executors.heartbeatThresholdSeconds).toBe(90);
    await mod.close();
  });

  it("computes overview with 90s stale detection, employee states, and graceful degradation", async () => {
    const freshHb = new Date(NOW.getTime() - 15_000);
    const staleHb = new Date(NOW.getTime() - 120_000);

    const ds = makeMockDataSource((sql) => {
      if (sql.includes('FROM "executors"')) {
        return [
          {
            id: EXEC_1,
            appName: "alice-macbook",
            status: "online",
            deviceFingerprint: "fp-alice-1",
            lastHeartbeat: freshHb,
            runningTaskCount: 2,
            reservedSlots: 1,
          },
          {
            id: EXEC_2,
            appName: "stale-worker",
            status: "online",
            deviceFingerprint: "fp-stale-2",
            lastHeartbeat: staleHb,
            runningTaskCount: 3,
            reservedSlots: 0,
          },
        ];
      }
      if (sql.includes('FROM "node"')) {
        return [
          {
            id: NODE_1,
            deviceFingerprint: "fp-alice-1",
            ownerUserId: 42,
            executorId: EXEC_1,
            capabilityProfile: "personal",
            status: "online",
            clientVersion: "1.4.0",
            lastHeartbeatAt: freshHb,
          },
        ];
      }
      if (sql.includes('FROM "executor_user_bindings"')) {
        return [{ executorId: EXEC_1, userId: 42 }];
      }
      if (sql.includes('FROM "employee_grant" g\n     INNER JOIN "employee"')) {
        return [
          {
            employeeId: EMP_1,
            name: "财务助手",
            title: "财务专员",
            avatar: null,
            employeeStatus: "published",
            deviceBinding: ["fp-alice-1"],
          },
          {
            employeeId: EMP_2,
            name: "研发助手",
            title: null,
            avatar: null,
            employeeStatus: "published",
            deviceBinding: ["fp-offline-only"],
          },
          {
            employeeId: EMP_3,
            name: "巡检助手",
            title: null,
            avatar: null,
            employeeStatus: "published",
            deviceBinding: [],
          },
        ];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            sessionId: SESS_1,
            title: "报销单审批",
            kind: "employee",
            status: "waiting_input",
            waitingFor: "等待审批 apr-sess1-abc",
            startedAt: freshHb,
            updatedAt: freshHb,
            contextEmployeeId: EMP_1,
            contextExtraEmployeeId: null,
          },
          {
            sessionId: SESS_2,
            title: "日志巡检",
            kind: "ops_watch",
            status: "running",
            waitingFor: null,
            startedAt: freshHb,
            updatedAt: staleHb,
            contextEmployeeId: null,
            contextExtraEmployeeId: EMP_3,
          },
        ];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [{ sessionId: SESS_1, pendingCount: 1 }];
      }
      if (sql.includes('FROM "employee_duty_charters"')) {
        // 模拟辅助表异常：不应导致整接口 500，而应标记 degraded=true。
        throw new Error("duty table temporarily unavailable");
      }
      if (sql.includes('FROM "agent_thread"')) {
        return [];
      }
      return [];
    });

    const service = new PresenceService(ds);
    const res = await service.getOverview(ALICE, NOW);

    expect(res.degraded).toBe(true);
    expect(res.degradedSections).toContain("duty");
    expect(res.checkedAt).toBe(NOW.toISOString());

    expect(res.executors).toMatchObject({
      online: 1,
      offline: 1,
      busy: 1,
      total: 2,
      heartbeatThresholdSeconds: 90,
    });
    expect(res.executors.personalNodes).toHaveLength(1);
    expect(res.executors.personalNodes[0]).toMatchObject({
      id: NODE_1,
      online: true,
      busy: true,
      runningTaskCount: 1,
    });

    // 状态排序：waiting_approval -> busy -> offline
    expect(res.employees.map((e) => [e.employeeId, e.state])).toEqual([
      [EMP_1, "waiting_approval"],
      [EMP_3, "busy"],
      [EMP_2, "offline"],
    ]);
    expect(res.employees[0]).toMatchObject({
      activeSessionCount: 1,
      waitingApprovalCount: 1,
      boundNodeOnline: true,
    });
    expect(res.employees[2].boundNodeOnline).toBe(false);

    // 活跃会话：待审批排最前
    expect(res.activeSessions).toHaveLength(2);
    expect(res.activeSessions[0]).toMatchObject({
      sessionId: SESS_1,
      waitingKind: "approval",
      pendingApprovalCount: 1,
      employeeId: EMP_1,
      employeeName: "财务助手",
    });
  });

  it("returns isomorphic 404 when USER lacks grant or viewer is non-role ApiKeyUser", async () => {
    const ds = makeMockDataSource(() => []);
    const service = new PresenceService(ds);

    await expect(service.getEmployeeDetail(EMP_1, ALICE, NOW)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      service.getEmployeeDetail(EMP_1, ALICE, NOW),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_NOT_FOUND,
    });

    const apiKey: ApiKeyUser = {
      type: "apiKey",
      userId: 42,
      apiKeyId: 7,
      keyPrefix: "acf_",
      scope: {} as never,
    };
    await expect(
      service.getEmployeeDetail(EMP_1, apiKey, NOW),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_NOT_FOUND,
    });
  });

  it("caps activeSessions at 20 and prioritizes approval-waiting sessions", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      sessionId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      title: `Session #${i + 1}`,
      kind: "employee",
      status: i === 24 ? "waiting_input" : "running",
      waitingFor: i === 24 ? "等待审批 apr-last-item" : null,
      startedAt: NOW,
      updatedAt: new Date(NOW.getTime() - i * 1000),
      contextEmployeeId: null,
      contextExtraEmployeeId: null,
    }));
    const ds = makeMockDataSource((sql) => {
      if (sql.includes('FROM "agent_sessions"')) return rows;
      return [];
    });
    const service = new PresenceService(ds);
    const res = await service.getOverview(ADMIN, NOW);

    expect(res.activeSessions).toHaveLength(20);
    expect(res.activeSessions[0].title).toBe("Session #25");
    expect(res.activeSessions[0].waitingKind).toBe("approval");
    expect(res.activeSessions[0].pendingApprovalCount).toBe(1);
  });

  it("returns detailed employee presence including duty, boundNodes, and pendingDecisionCount", async () => {
    const freshHb = new Date(NOW.getTime() - 10_000);
    const ds = makeMockDataSource((sql) => {
      if (sql.includes('FROM "employee" e\n       WHERE e."id" = $1')) {
        return [
          {
            employeeId: EMP_1,
            name: "值班小助手",
            title: "SRE",
            avatar: null,
            employeeStatus: "published",
          },
        ];
      }
      if (sql.includes('FROM "employee_duty_charters"')) {
        return [
          {
            employeeId: EMP_1,
            enabledCharterCount: 2,
            runningDutyCount: 0,
            lastDutyRunAt: freshHb,
          },
        ];
      }
      if (sql.includes('FROM "employee_decision"')) {
        return [{ pendingCount: 3 }];
      }
      return [];
    });

    const service = new PresenceService(ds);
    const detail = await service.getEmployeeDetail(EMP_1, ADMIN, NOW);

    expect(detail.degraded).toBe(false);
    expect(detail.state).toBe("on_duty");
    expect(detail.duty).toEqual({
      enabledCharterCount: 2,
      runningDutyCount: 0,
      lastDutyRunAt: freshHb.toISOString(),
    });
    expect(detail.pendingDecisionCount).toBe(3);
    expect(detail.lastActivityAt).toBe(freshHb.toISOString());
    expect(detail.boundNodeOnline).toBeNull();
  });

  it("PERF-07: caches getOverview per viewer key for 4s, coalesces in-flight calls, and bypasses cache when custom now is passed", async () => {
    const BOB: AuthUser = {
      id: 99,
      username: "bob",
      email: "bob@local",
      role: UserRole.USER,
      isActive: true,
    };

    let releaseFirst!: () => void;
    let blockFirstCall = true;
    const firstBarrier = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const ds = makeMockDataSource(async (sql) => {
      if (blockFirstCall && sql.includes('FROM "executors"')) {
        await firstBarrier;
      }
      return [];
    });
    const queryMock = ds.query as jest.Mock;
    const service = new PresenceService(ds);

    // 并发同视角请求合并为一次 DB 扇出
    const p1 = service.getOverview(ADMIN);
    const p2 = service.getOverview(ADMIN);
    releaseFirst();
    blockFirstCall = false;
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    const callsAfterAdminFirst = queryMock.mock.calls.length;
    expect(callsAfterAdminFirst).toBeGreaterThan(0);

    // 4s TTL 内命中缓存，不再打库
    const r3 = await service.getOverview(ADMIN);
    expect(r3).toBe(r1);
    expect(queryMock.mock.calls.length).toBe(callsAfterAdminFirst);

    // 视角键隔离：user:42 与 user:99 不共享 admin 缓存，且彼此隔离
    await service.getOverview(ALICE);
    const callsAfterAlice = queryMock.mock.calls.length;
    expect(callsAfterAlice).toBeGreaterThan(callsAfterAdminFirst);

    await service.getOverview(ALICE);
    expect(queryMock.mock.calls.length).toBe(callsAfterAlice);

    await service.getOverview(BOB);
    const callsAfterBob = queryMock.mock.calls.length;
    expect(callsAfterBob).toBeGreaterThan(callsAfterAlice);

    // 显式传入 now 绕过缓存，保证单测确定性
    const deterministic = await service.getOverview(ADMIN, NOW);
    expect(deterministic.checkedAt).toBe(NOW.toISOString());
    expect(queryMock.mock.calls.length).toBeGreaterThan(callsAfterBob);

    // TTL 过期后重新查库
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
    try {
      const callsBeforeExpire = queryMock.mock.calls.length;
      await service.getOverview(ADMIN);
      expect(queryMock.mock.calls.length).toBeGreaterThan(callsBeforeExpire);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("PERF-07: pushes employeeId filter down into queryActiveSessions for both ADMIN and USER getEmployeeDetail", async () => {
    const adminQueries: Array<{ sql: string; params?: unknown[] }> = [];
    const adminDs = makeMockDataSource((sql, params) => {
      adminQueries.push({ sql, params });
      if (sql.includes('FROM "employee" e\n       WHERE e."id" = $1')) {
        return [
          {
            employeeId: EMP_1,
            name: "值班小助手",
            title: "SRE",
            avatar: null,
            employeeStatus: "published",
          },
        ];
      }
      return [];
    });
    const adminService = new PresenceService(adminDs);
    await adminService.getEmployeeDetail(EMP_1, ADMIN, NOW);

    const adminSessionQuery = adminQueries.find((q) =>
      q.sql.includes('FROM "agent_sessions"'),
    );
    expect(adminSessionQuery).toBeDefined();
    expect(adminSessionQuery!.sql).toContain(
      `s."contextJson"->>'employeeId' = $1::text`,
    );
    expect(adminSessionQuery!.sql).toContain('FROM "agent_thread" t');
    expect(adminSessionQuery!.params).toEqual([EMP_1, 500]);

    const userQueries: Array<{ sql: string; params?: unknown[] }> = [];
    const userDs = makeMockDataSource((sql, params) => {
      userQueries.push({ sql, params });
      if (sql.includes('FROM "employee_grant" g\n     INNER JOIN "employee"')) {
        return [
          {
            employeeId: EMP_2,
            name: "研发助手",
            title: null,
            avatar: null,
            employeeStatus: "published",
            deviceBinding: [],
          },
        ];
      }
      return [];
    });
    const userService = new PresenceService(userDs);
    await userService.getEmployeeDetail(EMP_2, ALICE, NOW);

    const userSessionQuery = userQueries.find((q) =>
      q.sql.includes('FROM "agent_sessions"'),
    );
    expect(userSessionQuery).toBeDefined();
    expect(userSessionQuery!.sql).toContain(
      `s."contextJson"->>'employeeId' = $4::text`,
    );
    expect(userSessionQuery!.sql).toContain('FROM "agent_thread" t');
    expect(userSessionQuery!.params?.[3]).toBe(EMP_2);
    expect(userSessionQuery!.params?.[4]).toBe(500);
  });
});
