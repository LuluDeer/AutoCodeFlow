import { ConflictException } from "@nestjs/common";
import { EmployeeTriggerControlService } from "../employee-trigger-control.service";
import { computeNextCronFirePoint } from "../../task/fire-point.util";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

/**
 * R352 切片 A：EmployeeTriggerControlService 单测（假仓储 / 假 RunService / 假审计）。
 *
 * 覆盖冻结契约 §2.1 / §2.3 C1·C4：
 *  - disable：条件写 enabled=false（幂等，第二次不写审计）、不改 last/next、审计
 *    detail 精确 `{employeeId,triggerId,cronExpression}`、resource=employee、
 *    resourceId=employeeId。
 *  - enable：已启用幂等（不重算/不写审计）；从停用恢复时 `computeNextCronFirePoint`
 *    重算 nextRunAt；非法 cron 409 `EMPLOYEE_TRIGGER_INVALID_CRON` 且零写入零审计。
 *  - run-now：ran/skipped 返回形状；**不调用 triggerRepo.update**（next/last 不变）；
 *    两条路径都写 `employee.trigger.run`（skipped 无 sessionId）。
 *  - 404：员工不存在 `EMPLOYEE_NOT_FOUND`；trigger 不属于该员工
 *    `EMPLOYEE_TRIGGER_NOT_FOUND`（且不写任何状态/审计）。
 */

interface FakeTrigger {
  id: string;
  employeeId: string;
  kind: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
}

interface FakeState {
  employees: Array<{ id: string }>;
  triggers: FakeTrigger[];
  /** triggerRepo.update 的调用记录（没有调用 = 空）。 */
  updates: Array<{
    criteria: Record<string, unknown>;
    patch: Record<string, unknown>;
  }>;
  auditLogs: Array<Record<string, unknown>>;
  auditThrows?: boolean;
  runResult?: { status: "ran" | "skipped"; sessionId?: string };
  executeCalls: number;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    findOne: jest.fn(async ({ where }: any) => {
      const found = state.employees.find((row) => row.id === where.id);
      return found ?? null;
    }),
  };

  const triggerRepo: any = {
    findOne: jest.fn(async ({ where }: any) => {
      const row = state.triggers.find(
        (t) =>
          t.id === where.id &&
          (where.employeeId === undefined || t.employeeId === where.employeeId),
      );
      return row ?? null;
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        state.updates.push({ criteria, patch });
        const row = state.triggers.find(
          (t) =>
            t.id === criteria.id &&
            t.employeeId === criteria.employeeId &&
            (criteria.enabled === undefined || t.enabled === criteria.enabled),
        );
        if (!row) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      },
    ),
  };

  const runService: any = {
    execute: jest.fn(async (_trigger: FakeTrigger) => {
      state.executeCalls += 1;
      return state.runResult ?? { status: "ran", sessionId: "ses-1" };
    }),
  };

  // R40-S2：值守留痕 + 熔断记账（假实现，不落库；fail-open 路径由本服务自测覆盖）。
  const triggerRuns: any = {
    startRun: jest.fn(async () => ({ id: "run-1" })),
    finishRun: jest.fn(async () => undefined),
    // W40-7：预算闸放行 / 启用时清 streak（两者都是旁路，本 spec 只验主链）。
    guardBudget: jest.fn(async () => undefined),
    resetBudgetStreak: jest.fn(async () => undefined),
    registerSuccess: jest.fn(async () => undefined),
    registerFailure: jest.fn(async () => undefined),
    sanitizeError: jest.fn((err: unknown) =>
      err instanceof Error ? err.message : String(err),
    ),
  };

  const audit: any = {
    log: jest.fn(async (payload: Record<string, unknown>) => {
      if (state.auditThrows) throw new Error("audit db down");
      state.auditLogs.push(payload);
    }),
  };

  const service = new EmployeeTriggerControlService(
    triggerRepo,
    employeeRepo,
    runService,
    triggerRuns,
    audit,
  );
  return { service, employeeRepo, triggerRepo, runService, triggerRuns, audit };
}

function baseState(): FakeState {
  return {
    employees: [{ id: "emp-1" }],
    triggers: [],
    updates: [],
    auditLogs: [],
    executeCalls: 0,
  };
}

function triggerRow(patch: Partial<FakeTrigger> = {}): FakeTrigger {
  return {
    id: "trg-1",
    employeeId: "emp-1",
    kind: "cron",
    cronExpression: "0 9 * * *",
    timezone: "Asia/Shanghai",
    enabled: true,
    nextRunAt: new Date(Date.UTC(2026, 11, 10, 1, 0, 0)),
    lastRunAt: new Date(Date.UTC(2026, 11, 9, 1, 0, 0)),
    ...patch,
  };
}

const actor = { id: 7, username: "admin" } as unknown as AuthUser;

describe("EmployeeTriggerControlService（R352 · 停用/启用/立即运行）", () => {
  describe("disable", () => {
    it("① 启用行 → 条件写 enabled=false，next/last 原样保留，审计 detail 精确", async () => {
      const state = baseState();
      state.triggers = [triggerRow()];
      const { service, audit } = makeService(state);

      const result = await service.disable("emp-1", "trg-1", actor);

      expect(result).toEqual({
        id: "trg-1",
        kind: "cron",
        cronExpression: "0 9 * * *",
        timezone: "Asia/Shanghai",
        enabled: false,
        nextRunAt: new Date(Date.UTC(2026, 11, 10, 1, 0, 0)),
        lastRunAt: new Date(Date.UTC(2026, 11, 9, 1, 0, 0)),
        consecutiveFailures: 0,
        lastFailureAt: null,
        autoPausedReason: null,
      });
      expect(state.updates).toEqual([
        {
          criteria: { id: "trg-1", employeeId: "emp-1", enabled: true },
          patch: { enabled: false },
        },
      ]);
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledWith({
        userId: 7,
        username: "admin",
        action: "employee.trigger.disable",
        resource: "employee",
        resourceId: "emp-1",
        detail: {
          employeeId: "emp-1",
          triggerId: "trg-1",
          cronExpression: "0 9 * * *",
        },
      });
    });

    it("② 已停用再停用 → 幂等 200 语义：不写库、不写审计", async () => {
      const state = baseState();
      state.triggers = [triggerRow({ enabled: false })];
      const { service, audit, triggerRepo } = makeService(state);

      const result = await service.disable("emp-1", "trg-1", actor);

      expect(result.enabled).toBe(false);
      expect(triggerRepo.update).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
      expect(state.auditLogs).toHaveLength(0);
    });

    it("③ 员工不存在 → 404 EMPLOYEE_NOT_FOUND，且不查 trigger", async () => {
      const state = baseState();
      const { service, triggerRepo, audit } = makeService(state);

      await expect(
        service.disable("missing", "trg-1", actor),
      ).rejects.toMatchObject({
        errorCode: "EMPLOYEE_NOT_FOUND",
      });
      expect(triggerRepo.findOne).not.toHaveBeenCalled();
      expect(state.updates).toHaveLength(0);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("④ trigger 不属于该员工 → 404 EMPLOYEE_TRIGGER_NOT_FOUND，零写入零审计", async () => {
      const state = baseState();
      state.triggers = [triggerRow({ employeeId: "emp-other" })];
      const { service, audit } = makeService(state);

      await expect(
        service.disable("emp-1", "trg-1", actor),
      ).rejects.toMatchObject({
        errorCode: "EMPLOYEE_TRIGGER_NOT_FOUND",
      });
      expect(state.updates).toHaveLength(0);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("⑤ 审计写失败不回滚已成功的停用（best-effort）", async () => {
      const state = baseState();
      state.triggers = [triggerRow()];
      state.auditThrows = true;
      const { service } = makeService(state);

      await expect(
        service.disable("emp-1", "trg-1", actor),
      ).resolves.toMatchObject({
        enabled: false,
      });
      expect(state.triggers[0].enabled).toBe(false);
    });
  });

  describe("enable", () => {
    it("⑥ 停用行 → 重算 nextRunAt（覆盖旧哨兵）并写 enabled=true，审计 1 行", async () => {
      const sentinel = new Date(Date.UTC(2099, 0, 1, 0, 0, 0));
      const state = baseState();
      state.triggers = [
        triggerRow({
          enabled: false,
          nextRunAt: sentinel,
          lastRunAt: new Date(Date.UTC(2026, 11, 9, 1, 0, 0)),
        }),
      ];
      const { service, audit } = makeService(state);

      const expectedNext = computeNextCronFirePoint(
        "0 9 * * *",
        "Asia/Shanghai",
      );

      const result = await service.enable("emp-1", "trg-1", actor);

      expect(result.enabled).toBe(true);
      expect(result.nextRunAt).toEqual(expectedNext);
      expect(result.lastRunAt).toEqual(
        new Date(Date.UTC(2026, 11, 9, 1, 0, 0)),
      );
      expect(state.updates).toEqual([
        {
          criteria: { id: "trg-1", employeeId: "emp-1", enabled: false },
          patch: {
            enabled: true,
            nextRunAt: expectedNext,
            consecutiveFailures: 0,
            lastFailureAt: null,
            autoPausedReason: null,
          },
        },
      ]);
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledWith({
        userId: 7,
        username: "admin",
        action: "employee.trigger.enable",
        resource: "employee",
        resourceId: "emp-1",
        detail: {
          employeeId: "emp-1",
          triggerId: "trg-1",
          cronExpression: "0 9 * * *",
        },
      });
    });

    it("⑦ 已启用再启用 → 幂等：不重算、不写库、不写审计", async () => {
      const sentinel = new Date(Date.UTC(2099, 0, 1, 0, 0, 0));
      const state = baseState();
      state.triggers = [triggerRow({ enabled: true, nextRunAt: sentinel })];
      const { service, audit, triggerRepo } = makeService(state);

      const result = await service.enable("emp-1", "trg-1", actor);

      expect(result.enabled).toBe(true);
      expect(result.nextRunAt).toEqual(sentinel);
      expect(triggerRepo.update).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("⑧ 非法 cron → 409 EMPLOYEE_TRIGGER_INVALID_CRON，DB 与审计零变化", async () => {
      const sentinel = new Date(Date.UTC(2099, 0, 1, 0, 0, 0));
      const state = baseState();
      state.triggers = [
        triggerRow({
          enabled: false,
          cronExpression: "not a cron",
          nextRunAt: sentinel,
        }),
      ];
      const { service, audit } = makeService(state);

      const rejected = service.enable("emp-1", "trg-1", actor);
      await expect(rejected).rejects.toMatchObject({
        errorCode: "EMPLOYEE_TRIGGER_INVALID_CRON",
      });
      await expect(rejected).rejects.toBeInstanceOf(ConflictException);
      expect(state.updates).toHaveLength(0);
      expect(state.triggers[0].enabled).toBe(false);
      expect(state.triggers[0].nextRunAt).toEqual(sentinel);
      expect(audit.log).not.toHaveBeenCalled();
    });

    it("⑨ trigger 不存在 → 404 EMPLOYEE_TRIGGER_NOT_FOUND", async () => {
      const state = baseState();
      const { service, audit } = makeService(state);

      await expect(
        service.enable("emp-1", "missing", actor),
      ).rejects.toMatchObject({
        errorCode: "EMPLOYEE_TRIGGER_NOT_FOUND",
      });
      expect(state.updates).toHaveLength(0);
      expect(audit.log).not.toHaveBeenCalled();
    });
  });

  describe("runNow", () => {
    it("⑩ ran → 返回 sessionId，execute 收到同一 trigger，next/last 不变（不写库）", async () => {
      const state = baseState();
      state.triggers = [triggerRow()];
      state.runResult = { status: "ran", sessionId: "ses-1" };
      const { service, runService, audit, triggerRepo } = makeService(state);

      const result = await service.runNow("emp-1", "trg-1", actor);

      expect(result).toEqual({ status: "ran", sessionId: "ses-1" });
      expect(runService.execute).toHaveBeenCalledTimes(1);
      expect(state.executeCalls).toBe(1);
      expect(triggerRepo.update).not.toHaveBeenCalled();
      expect(state.triggers[0].nextRunAt).toEqual(
        new Date(Date.UTC(2026, 11, 10, 1, 0, 0)),
      );
      expect(state.triggers[0].lastRunAt).toEqual(
        new Date(Date.UTC(2026, 11, 9, 1, 0, 0)),
      );
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledWith({
        userId: 7,
        username: "admin",
        action: "employee.trigger.run",
        resource: "employee",
        resourceId: "emp-1",
        detail: {
          employeeId: "emp-1",
          triggerId: "trg-1",
          status: "ran",
          sessionId: "ses-1",
        },
      });
    });

    it("⑪ skipped → 返回 {status:'skipped'} 且无 sessionId 键；审计仍写（无 sessionId）", async () => {
      const state = baseState();
      state.triggers = [triggerRow()];
      state.runResult = { status: "skipped" };
      const { service, audit } = makeService(state);

      const result = await service.runNow("emp-1", "trg-1", actor);

      expect(result).toEqual({ status: "skipped" });
      expect(result).not.toHaveProperty("sessionId");
      expect(audit.log).toHaveBeenCalledWith({
        userId: 7,
        username: "admin",
        action: "employee.trigger.run",
        resource: "employee",
        resourceId: "emp-1",
        detail: {
          employeeId: "emp-1",
          triggerId: "trg-1",
          status: "skipped",
        },
      });
    });

    it("⑫ run-now 不接受的 trigger 归属 → 404 且不调用 execute", async () => {
      const state = baseState();
      const { service, runService } = makeService(state);

      await expect(
        service.runNow("emp-1", "trg-1", actor),
      ).rejects.toMatchObject({
        errorCode: "EMPLOYEE_TRIGGER_NOT_FOUND",
      });
      expect(runService.execute).not.toHaveBeenCalled();
    });
  });
});
