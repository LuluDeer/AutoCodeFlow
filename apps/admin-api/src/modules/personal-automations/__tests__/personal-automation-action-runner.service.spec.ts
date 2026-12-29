import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeskService } from "../../employee/employee-desk.service";
import { EmployeeGrantService } from "../../employee/employee-grant.service";
import { TaskService } from "../../task/task.service";
import { PersonalAutomationActionRunnerService } from "../personal-automation-action-runner.service";
import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "../personal-automations.constants";
import type {
  PersonalAutomation,
  PersonalAutomationActionConfig,
  PersonalAutomationActionType,
  PersonalAutomationTriggerConfig,
} from "../entities/personal-automation.entity";

/**
 * Wave 42 Slice AUTO-1：run_employee / run_task 动作执行协作者单测。
 *
 * 用 ModuleRef 替身按 token 解析 EmployeeGrantService / EmployeeDeskService / TaskService，
 * 验证授权复核 fail-closed、模板插值、sessionId 回传、可选摘要通知与任务权限失败收敛。
 */
const AUTO_ID = "11111111-1111-4111-8111-111111111111";
const baseDate = new Date("2026-12-26T08:00:00Z");

function seedAutomation(
  overrides: Partial<PersonalAutomation> = {},
): PersonalAutomation {
  return {
    id: AUTO_ID,
    name: "晨间失败任务分诊",
    description: null,
    ownerUserId: "2",
    triggerType: "schedule",
    triggerConfig: {} as PersonalAutomationTriggerConfig,
    actionType: "run_employee" as PersonalAutomationActionType,
    actionConfig: {
      employeeId: "emp-1",
      promptTemplate: "请处理 {{event.title}}：{{event.summary}}",
      notifySummary: true,
    } as PersonalAutomationActionConfig,
    webhookTokenHash: null,
    webhookTokenPrefix: null,
    employeeSessionId: null,
    enabled: true,
    lastRunAt: null,
    runCount: 0,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeRunner(
  opts: {
    grant?: { findActiveForUser: jest.Mock } | null;
    desk?: { startSession: jest.Mock } | null;
    task?: { trigger: jest.Mock } | null;
    notifications?: { create: jest.Mock } | null;
  } = {},
) {
  const services = new Map<unknown, unknown>();
  if (opts.grant !== null) {
    services.set(
      EmployeeGrantService,
      opts.grant ?? {
        findActiveForUser: jest.fn(async () => ({ id: "grant-1" })),
      },
    );
  }
  if (opts.desk !== null) {
    services.set(
      EmployeeDeskService,
      opts.desk ?? {
        startSession: jest.fn(async () => ({ sessionId: "sess-1" })),
      },
    );
  }
  if (opts.task !== null) {
    services.set(
      TaskService,
      opts.task ?? {
        trigger: jest.fn(async () => ({ id: "exec-1" })),
      },
    );
  }
  const moduleRef = {
    get: jest.fn((token: unknown) => {
      if (!services.has(token)) throw new Error("provider not found");
      return services.get(token);
    }),
  };
  const notifications =
    opts.notifications === undefined
      ? { create: jest.fn(async () => ({ id: "notif-1" })) }
      : opts.notifications;
  const runner = new PersonalAutomationActionRunnerService(
    moduleRef as never,
    null,
    notifications as never,
  );
  return { runner, moduleRef, notifications, services };
}

describe("PersonalAutomationActionRunnerService（Wave 42 AUTO-1）", () => {
  it("run_employee：授权不存在/已过期时 fail-closed，绝不启动会话也不发摘要", async () => {
    const grant = { findActiveForUser: jest.fn(async () => null) };
    const desk = { startSession: jest.fn() };
    const { runner, notifications } = makeRunner({ grant, desk });

    const outcome = await runner.execute(seedAutomation(), {
      title: "Alert",
      summary: "CPU high",
    });
    expect(outcome).toEqual({
      status: "failed",
      detail: "employee grant missing or expired",
    });
    expect(grant.findActiveForUser).toHaveBeenCalledWith("emp-1", 2);
    expect(desk.startSession).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it("run_employee：授权 active 时插值 {{event.*}} 并启动会话，回传 sessionId + 摘要通知", async () => {
    const grant = { findActiveForUser: jest.fn(async () => ({ id: "g1" })) };
    const desk = {
      startSession: jest.fn(async () => ({ sessionId: "sess-42" })),
    };
    const { runner, notifications } = makeRunner({ grant, desk });

    const outcome = await runner.execute(seedAutomation(), {
      title: "Pipeline failed",
      summary: "build #7 red",
    });
    expect(outcome).toEqual({
      status: "ok",
      detail: "employee session started: sess-42",
      sessionId: "sess-42",
    });
    expect(desk.startSession).toHaveBeenCalledTimes(1);
    const [employeeId, body, owner] = desk.startSession.mock
      .calls[0] as unknown as [
      string,
      { prompt: string; title?: string },
      { id: number; role: UserRole },
    ];
    expect(employeeId).toBe("emp-1");
    expect(body.prompt).toBe("请处理 Pipeline failed：build #7 red");
    expect(body.title).toBe("晨间失败任务分诊");
    expect(owner.id).toBe(2);
    expect(owner.role).toBe(UserRole.USER);

    expect(notifications.create).toHaveBeenCalledTimes(1);
    const notifyArg = notifications.create.mock.calls[0][0] as {
      userId: number;
      kind: string;
      summary: string;
      payload: Record<string, unknown>;
    };
    expect(notifyArg.userId).toBe(2);
    expect(notifyArg.kind).toBe("personal_automation.run_employee");
    expect(notifyArg.payload).toMatchObject({
      automationId: AUTO_ID,
      employeeId: "emp-1",
      sessionId: "sess-42",
      triggerType: "schedule",
    });
  });

  it("run_employee：未开启 notifySummary 不发摘要通知；渲染结果超长被截断到 4000 字符", async () => {
    const desk = {
      startSession: jest.fn(async () => ({ sessionId: "sess-2" })),
    };
    const { runner, notifications } = makeRunner({ desk });
    const longTemplate = "A".repeat(
      PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX + 800,
    );

    const outcome = await runner.execute(
      seedAutomation({
        actionConfig: {
          employeeId: "emp-1",
          promptTemplate: longTemplate,
          notifySummary: false,
        },
      }),
      {},
    );
    expect(outcome.status).toBe("ok");
    expect(notifications.create).not.toHaveBeenCalled();
    const [, body] = desk.startSession.mock.calls[0] as unknown as [
      string,
      { prompt: string },
    ];
    expect(body.prompt.length).toBe(PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX);
  });

  it("run_employee：渲染后 prompt 为空 / 配置缺失 / 会话启动异常 均收敛为 failed", async () => {
    const desk = {
      startSession: jest.fn(async () => {
        throw new Error("employee quota exceeded");
      }),
    };
    const { runner } = makeRunner({ desk });

    const empty = await runner.execute(
      seedAutomation({
        actionConfig: {
          employeeId: "emp-1",
          promptTemplate: "{{event.missing}}",
        },
      }),
      {},
    );
    expect(empty).toEqual({
      status: "failed",
      detail: "rendered prompt is empty",
    });

    const missingConfig = await runner.execute(
      seedAutomation({ actionConfig: { employeeId: "emp-1" } }),
      {},
    );
    expect(missingConfig.status).toBe("failed");
    expect(missingConfig.detail).toContain("run_employee requires");

    const throws = await runner.execute(seedAutomation(), { title: "x" });
    expect(throws.status).toBe("failed");
    expect(throws.detail).toContain("employee quota exceeded");
    expect(throws.detail).not.toContain("sess-");
  });

  it("run_employee：依赖服务缺席时 fail-closed 记 failed（不抛）", async () => {
    const noGrant = makeRunner({ grant: null });
    const a = await noGrant.runner.execute(seedAutomation(), {});
    expect(a).toEqual({
      status: "failed",
      detail: "employee grant service unavailable",
    });

    const noDesk = makeRunner({ desk: null });
    const b = await noDesk.runner.execute(seedAutomation(), {});
    expect(b).toEqual({
      status: "failed",
      detail: "employee desk service unavailable",
    });
  });

  it("run_task：缺少 taskId / 任务触发权限失败 均收敛 failed；成功以 owner 身份 trigger 并透传执行 id", async () => {
    const task = {
      trigger: jest.fn(async () => ({ id: "exec-9" })),
    };
    const { runner } = makeRunner({ task });

    const noTaskId = await runner.execute(
      seedAutomation({ actionType: "run_task", actionConfig: {} }),
      {},
    );
    expect(noTaskId).toEqual({
      status: "failed",
      detail: "run_task requires taskId",
    });

    const ok = await runner.execute(
      seedAutomation({
        actionType: "run_task",
        actionConfig: { taskId: "task-7" },
      }),
      {},
    );
    expect(ok).toEqual({
      status: "ok",
      detail: "task execution triggered: exec-9",
      sessionId: null,
    });
    expect(task.trigger).toHaveBeenCalledWith(
      "task-7",
      {},
      { id: 2, role: UserRole.USER },
    );

    task.trigger.mockRejectedValueOnce(new Error("无权限操作该任务"));
    const denied = await runner.execute(
      seedAutomation({
        actionType: "run_task",
        actionConfig: { taskId: "task-8" },
      }),
      {},
    );
    expect(denied.status).toBe("failed");
    expect(denied.detail).toContain("task trigger failed");
    expect(denied.detail).toContain("无权限操作该任务");
  });

  it("run_task：TaskService 缺席 fail-closed", async () => {
    const { runner } = makeRunner({ task: null });
    const outcome = await runner.execute(
      seedAutomation({
        actionType: "run_task",
        actionConfig: { taskId: "t1" },
      }),
      {},
    );
    expect(outcome).toEqual({
      status: "failed",
      detail: "task service unavailable",
    });
  });
});
