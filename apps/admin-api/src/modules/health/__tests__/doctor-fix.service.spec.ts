import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import type { DataSource } from "typeorm";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { ErrorCode } from "../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  ControlPlaneDoctorFixService,
  DOCTOR_FIX_AUDIT_ACTION,
  DOCTOR_FIX_AUDIT_RESOURCE,
} from "../doctor-fix.service";
import { DOCTOR_FIX_ACTION_IDS } from "../dto/doctor-fix.dto";
import { HealthController } from "../health.controller";
import type { HealthService } from "../health.service";

interface TableFixtureState {
  imPairingsExpired: number;
  nodePairingsExpired: number;
  staleResumeMarkers: number;
  expiredDurableApprovals: number;
  missingTables?: ReadonlySet<string>;
  tableErrors?: Record<string, Error>;
  auditThrows?: boolean;
}

function createHarness(initial: Partial<TableFixtureState> = {}) {
  const state: TableFixtureState = {
    imPairingsExpired: initial.imPairingsExpired ?? 3,
    nodePairingsExpired: initial.nodePairingsExpired ?? 2,
    staleResumeMarkers: initial.staleResumeMarkers ?? 4,
    expiredDurableApprovals: initial.expiredDurableApprovals ?? 1,
    missingTables: initial.missingTables ?? new Set<string>(),
    tableErrors: initial.tableErrors ?? {},
    auditThrows: initial.auditThrows ?? false,
  };

  const calls: Array<{ sql: string; params: unknown[] }> = [];

  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    const normalized = sql.replace(/\s+/g, " ").trim();

    const tableMatch = normalized.match(/FROM\s+"([^"]+)"|UPDATE\s+"([^"]+)"/i);
    const tableName = tableMatch?.[1] ?? tableMatch?.[2] ?? "";

    if (state.missingTables?.has(tableName)) {
      const err = Object.assign(
        new Error(`relation "${tableName}" does not exist`),
        { code: "42P01" },
      );
      throw err;
    }
    if (state.tableErrors?.[tableName]) {
      throw state.tableErrors[tableName];
    }

    const isSelect = /^SELECT\s+COUNT/i.test(normalized);

    if (tableName === "im_pairing_requests") {
      if (isSelect) return [{ count: state.imPairingsExpired }];
      const affected = state.imPairingsExpired;
      state.imPairingsExpired = 0;
      return [
        Array.from({ length: affected }, (_, idx) => ({ id: `im-${idx + 1}` })),
        affected,
      ];
    }

    if (tableName === "node_pairing_requests") {
      if (isSelect) return [{ count: state.nodePairingsExpired }];
      const affected = state.nodePairingsExpired;
      state.nodePairingsExpired = 0;
      return Array.from({ length: affected }, (_, idx) => ({
        id: `node-${idx + 1}`,
      }));
    }

    if (tableName === "agent_session_resume_markers") {
      if (isSelect) return [{ count: state.staleResumeMarkers }];
      const affected = state.staleResumeMarkers;
      state.staleResumeMarkers = 0;
      return [
        Array.from({ length: affected }, (_, idx) => ({
          id: `marker-${idx + 1}`,
        })),
        affected,
      ];
    }

    if (tableName === "agent_durable_approvals") {
      if (isSelect) return [{ count: state.expiredDurableApprovals }];
      const affected = state.expiredDurableApprovals;
      state.expiredDurableApprovals = 0;
      return [
        Array.from({ length: affected }, (_, idx) => ({
          id: `approval-${idx + 1}`,
        })),
        affected,
      ];
    }

    throw new Error(`Unexpected SQL in test harness: ${normalized}`);
  });

  const auditLog = jest.fn(async () => {
    if (state.auditThrows) {
      throw new Error("audit_logs unavailable");
    }
  });

  const dataSource = { query } as unknown as DataSource;
  const auditService = { log: auditLog } as unknown as AuditService;
  const service = new ControlPlaneDoctorFixService(dataSource, auditService);

  return { service, state, calls, query, auditLog };
}

describe("ControlPlaneDoctorFixService", () => {
  it("getCatalog：返回全部 4 个幂等修复动作且默认 dryRun=true", () => {
    const { service } = createHarness();
    const catalog = service.getCatalog();

    expect(catalog.defaultDryRun).toBe(true);
    expect(catalog.actions.map((a) => a.actionId)).toEqual([
      ...DOCTOR_FIX_ACTION_IDS,
    ]);
    for (const item of catalog.actions) {
      expect(item.idempotent).toBe(true);
      expect(item.defaultDryRun).toBe(true);
      expect(item.targetTable.length).toBeGreaterThan(0);
    }
  });

  it("默认 dryRun=true：只执行 SELECT COUNT，绝不写库也不落审计", async () => {
    const { service, calls, auditLog, state } = createHarness({
      imPairingsExpired: 3,
      nodePairingsExpired: 0,
      staleResumeMarkers: 5,
      expiredDurableApprovals: 2,
    });

    const report = await service.runFix(undefined, {
      id: 7,
      username: "admin",
    });

    expect(report.dryRun).toBe(true);
    expect(Number.isNaN(Date.parse(report.executedAt))).toBe(false);
    expect(report.actions).toEqual([
      expect.objectContaining({
        actionId: "expire_stale_im_pairings",
        status: "would_fix",
        affectedCount: 3,
      }),
      expect.objectContaining({
        actionId: "expire_stale_node_pairings",
        status: "noop",
        affectedCount: 0,
      }),
      expect.objectContaining({
        actionId: "clear_stale_resume_markers",
        status: "would_fix",
        affectedCount: 5,
      }),
      expect.objectContaining({
        actionId: "prune_expired_durable_approvals",
        status: "would_fix",
        affectedCount: 2,
      }),
    ]);

    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(call.sql).toMatch(/^\s*SELECT\s+COUNT/i);
      expect(call.sql).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/i);
    }
    // 校验 agent_session_resume_markers 使用 camelCase 列名，agent_durable_approvals 使用 snake_case 列名
    expect(calls[2].sql).toContain('"settledAt"');
    expect(calls[2].sql).toContain('"resumedAt"');
    expect(calls[2].sql).toContain('"startedAt"');
    expect(calls[3].sql).toContain('"revoked_at"');
    expect(calls[3].sql).toContain('"expires_at"');

    expect(auditLog).not.toHaveBeenCalled();
    expect(state.imPairingsExpired).toBe(3);
    expect(state.staleResumeMarkers).toBe(5);
    expect(state.expiredDurableApprovals).toBe(2);
  });

  it("dryRun=false 实跑：执行真实修复并落审计；二次重复执行严格幂等（全部 noop）", async () => {
    const { service, calls, auditLog } = createHarness({
      imPairingsExpired: 2,
      nodePairingsExpired: 1,
      staleResumeMarkers: 4,
      expiredDurableApprovals: 3,
    });

    const first = await service.runFix(
      { dryRun: false },
      { id: 42, username: "ops-admin" },
    );

    expect(first.dryRun).toBe(false);
    expect(
      first.actions.map((a) => [a.actionId, a.status, a.affectedCount]),
    ).toEqual([
      ["expire_stale_im_pairings", "fixed", 2],
      ["expire_stale_node_pairings", "fixed", 1],
      ["clear_stale_resume_markers", "fixed", 4],
      ["prune_expired_durable_approvals", "fixed", 3],
    ]);

    // 校验 durable approvals 透传 actor.id 进 revoked_by
    const approvalCall = calls.find((c) =>
      c.sql.includes('"agent_durable_approvals"'),
    );
    expect(approvalCall?.sql).toMatch(/UPDATE\s+"agent_durable_approvals"/i);
    expect(approvalCall?.params[1]).toBe(42);
    expect(approvalCall?.params[2]).toBe("doctor_auto_fix:expired");

    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        username: "ops-admin",
        action: DOCTOR_FIX_AUDIT_ACTION,
        resource: DOCTOR_FIX_AUDIT_RESOURCE,
        resourceId: "control-plane",
        result: "success",
        detail: expect.objectContaining({
          dryRun: false,
          totalAffected: 10,
          requestedActions: [...DOCTOR_FIX_ACTION_IDS],
        }),
      }),
    );

    // 二次重复执行：幂等返回全部 noop、affectedCount=0
    const second = await service.runFix(
      { dryRun: false },
      { id: 42, username: "ops-admin" },
    );
    expect(
      second.actions.every((a) => a.status === "noop" && a.affectedCount === 0),
    ).toBe(true);
    expect(auditLog).toHaveBeenCalledTimes(2);
  });

  it("支持按 actions 子集筛选（去重并保持规范顺序），未知 actionId 报 VALIDATION_FAILED", async () => {
    const { service, calls } = createHarness();

    const report = await service.runFix({
      dryRun: true,
      actions: [
        "prune_expired_durable_approvals",
        "EXPIRE_STALE_IM_PAIRINGS",
        "expire_stale_im_pairings",
      ],
    });

    expect(report.actions.map((a) => a.actionId)).toEqual([
      "expire_stale_im_pairings",
      "prune_expired_durable_approvals",
    ]);
    expect(calls).toHaveLength(2);

    await expect(
      service.runFix({ actions: ["non_existent_action"] }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });
  });

  it("resumeMarkerTtlHours 校验越界与自定义保留窗口计算", async () => {
    const { service, calls } = createHarness();
    const before = Date.now();
    await service.runFix({
      dryRun: true,
      actions: ["clear_stale_resume_markers"],
      resumeMarkerTtlHours: 24,
    });
    const after = Date.now();

    const cutoff = calls[0].params[0] as Date;
    expect(cutoff).toBeInstanceOf(Date);
    const expectedMin = before - 24 * 3600 * 1000 - 100;
    const expectedMax = after - 24 * 3600 * 1000 + 100;
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(expectedMin);
    expect(cutoff.getTime()).toBeLessThanOrEqual(expectedMax);

    await expect(
      service.runFix({ resumeMarkerTtlHours: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.runFix({ resumeMarkerTtlHours: 99999 }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });
  });

  it("未迁移表（PG 42P01）fail-open 为 skipped，不阻断其余修复动作", async () => {
    const { service } = createHarness({
      imPairingsExpired: 2,
      nodePairingsExpired: 5,
      staleResumeMarkers: 1,
      expiredDurableApprovals: 1,
      missingTables: new Set(["node_pairing_requests", "im_pairing_requests"]),
    });

    const report = await service.runFix({ dryRun: false });
    const byId = Object.fromEntries(report.actions.map((a) => [a.actionId, a]));

    expect(byId.expire_stale_im_pairings).toMatchObject({
      status: "skipped",
      affectedCount: 0,
    });
    expect(byId.expire_stale_node_pairings).toMatchObject({
      status: "skipped",
      affectedCount: 0,
    });
    expect(byId.clear_stale_resume_markers).toMatchObject({
      status: "fixed",
      affectedCount: 1,
    });
    expect(byId.prune_expired_durable_approvals).toMatchObject({
      status: "fixed",
      affectedCount: 1,
    });
  });

  it("AuditService 写入异常时实跑 fail-open，正常返回修复结果", async () => {
    const { service, auditLog } = createHarness({
      imPairingsExpired: 1,
      nodePairingsExpired: 0,
      staleResumeMarkers: 0,
      expiredDurableApprovals: 0,
      auditThrows: true,
    });

    const report = await service.runFix({ dryRun: false });
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(report.actions[0]).toMatchObject({
      actionId: "expire_stale_im_pairings",
      status: "fixed",
      affectedCount: 1,
    });
  });

  it("HealthController.doctorFix / doctorFixCatalog：挂 JwtAuthGuard + Roles(ADMIN)、无 WriteGuard，正确委托", async () => {
    for (const handler of [
      HealthController.prototype.doctorFix,
      HealthController.prototype.doctorFixCatalog,
    ]) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
      const roles = Reflect.getMetadata(ROLES_KEY, handler) as unknown[];
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);

      expect(guards).toContain(JwtAuthGuard);
      expect(roles).toEqual([UserRole.ADMIN]);
      expect(writeGuard).toBeUndefined();
    }

    const { service, auditLog } = createHarness({
      imPairingsExpired: 2,
      nodePairingsExpired: 0,
      staleResumeMarkers: 0,
      expiredDurableApprovals: 0,
    });
    const controller = new HealthController(
      {} as HealthService,
      undefined,
      service,
    );

    const catalog = controller.doctorFixCatalog();
    expect(catalog.actions).toHaveLength(4);

    const adminUser = {
      id: 9,
      username: "root-admin",
      role: UserRole.ADMIN,
    } as AuthUser;
    const report = await controller.doctorFix(
      { dryRun: false, actions: ["expire_stale_im_pairings"] },
      adminUser,
    );
    expect(report.dryRun).toBe(false);
    expect(report.actions).toHaveLength(1);
    expect(report.actions[0]).toMatchObject({
      actionId: "expire_stale_im_pairings",
      status: "fixed",
      affectedCount: 2,
    });
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 9, username: "root-admin" }),
    );

    const unwired = new HealthController({} as HealthService);
    expect(() => unwired.doctorFixCatalog()).toThrow(
      ServiceUnavailableException,
    );
    await expect(unwired.doctorFix({})).rejects.toMatchObject({
      errorCode: ErrorCode.DEPENDENCY_UNAVAILABLE,
    });
  });
});
