import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { BadRequestException } from "@nestjs/common";
import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { EmployeeTrigger } from "../../entities/employee-trigger.entity";
import { Capability } from "../../../capability/entities/capability.entity";
import { EmployeeRunService } from "../employee-run.service";
import { EmployeeThreadService } from "../../employee-thread.service";
import { AgentSessionService } from "../../../agent/runtime/agent-session.service";
import { AuditService } from "../../../audit/audit.service";
import {
  SESSION_TOOL_ALLOWLIST,
  ALL_AGENT_TOOL_SPECS,
} from "../../../agent/tools/tool-registry";

/**
 * 切片 B：EmployeeRunService 单测（假仓储）。
 * 覆盖任务书 §3.6 执行侧两条：
 *  (d) 版本已 deprecated 时跳过执行（warn，不建会话、不入队）；
 *  (e) capability_set 含不存在 key 时执行失败（fail-closed，不建会话）。
 * 另断言 employee_run 白名单为纯只读集、无写/删除/触发类工具。
 */

const makeRepos = () => ({
  employeeRepo: { findOne: jest.fn() },
  versionRepo: { findOne: jest.fn() },
  capabilityRepo: { find: jest.fn() },
});

describe("EmployeeRunService", () => {
  let service: EmployeeRunService;
  let repos: ReturnType<typeof makeRepos>;
  let sessions: { create: jest.Mock; finish: jest.Mock };
  let threads: { createForSession: jest.Mock };
  let queue: { add: jest.Mock };
  let audit: { log: jest.Mock };

  const trigger: EmployeeTrigger = {
    id: "trg-1",
    employeeId: "emp-1",
    employeeVersionId: "v1",
    kind: "cron",
    cronExpression: "*/2 * * * *",
    timezone: "Asia/Shanghai",
    params: { goal: "巡检日报" },
    enabled: true,
    consecutiveFailures: 0,
    lastFailureAt: null,
    autoPausedReason: null,
    nextRunAt: new Date(),
    lastRunAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    version: null as never,
    employee: null as never,
  };

  beforeEach(async () => {
    repos = makeRepos();
    sessions = {
      create: jest.fn(async () => ({ id: "sess-1" })),
      finish: jest.fn(async () => undefined),
    };
    threads = {
      createForSession: jest.fn(async () => ({ id: "thr-1" })),
    };
    queue = { add: jest.fn(async () => undefined) };
    audit = { log: jest.fn(async () => undefined) };

    const module = await Test.createTestingModule({
      providers: [
        EmployeeRunService,
        { provide: getRepositoryToken(Employee), useValue: repos.employeeRepo },
        {
          provide: getRepositoryToken(EmployeeVersion),
          useValue: repos.versionRepo,
        },
        {
          provide: getRepositoryToken(Capability),
          useValue: repos.capabilityRepo,
        },
        { provide: AgentSessionService, useValue: sessions },
        { provide: EmployeeThreadService, useValue: threads },
        { provide: "BullQueue_agent-jobs", useValue: queue },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    service = module.get(EmployeeRunService);
  });

  const seedEmployee = (over: Partial<Employee> = {}) =>
    repos.employeeRepo.findOne.mockResolvedValue({
      id: "emp-1",
      name: "日报员工",
      status: "published",
      ...over,
    } as Employee);

  const seedVersion = (over: Partial<EmployeeVersion> = {}) =>
    repos.versionRepo.findOne.mockResolvedValue({
      id: "v1",
      status: "published",
      personaPrompt: "你是财务日报助手",
      capabilitySet: ["browser"],
      triggerConfig: [],
      ...over,
    } as EmployeeVersion);

  it("(d) published 版本：建 employee_run 会话、入队、写审计（actor/principal/capability 落 detail）", async () => {
    seedEmployee();
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);

    const result = await service.execute(trigger);

    expect(result).toEqual({ status: "ran", sessionId: "sess-1" });
    expect(sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "employee_run",
        triggerSource: "cron:employee_trigger",
        createdBy: "system:employee_trigger",
        scope: {},
        context: expect.objectContaining({
          employeeId: "emp-1",
          versionId: "v1",
          persona: "你是财务日报助手",
          instruction: "巡检日报",
          capabilitySet: ["browser"],
        }),
      }),
    );
    expect(queue.add).toHaveBeenCalledWith(
      "run",
      { sessionId: "sess-1", reason: "trigger:cron" },
      { jobId: "sess-1", attempts: 1 },
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.run",
        resource: "employee",
        resourceId: "emp-1",
        detail: expect.objectContaining({
          actor: "employee:emp-1",
          principal: "system:employee_trigger",
          capability: "employee.run",
          sessionId: "sess-1",
          threadId: "thr-1",
        }),
      }),
    );
  });

  it("(d1b) 会话锚点：建会话后、入队前落 system 线程（版本锁定 + S + 项目区间）", async () => {
    seedEmployee({ projectId: "proj-42" });
    seedVersion({ capabilitySet: ["browser", "notify.send"] });
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
      { key: "notify.send" } as Capability,
    ]);

    const order: string[] = [];
    sessions.create.mockImplementation(async () => {
      order.push("session");
      return { id: "sess-1" };
    });
    threads.createForSession.mockImplementation(async () => {
      order.push("thread");
      return { id: "thr-1" };
    });
    queue.add.mockImplementation(async () => {
      order.push("queue");
      return undefined;
    });

    const result = await service.execute(trigger);
    expect(result).toEqual({ status: "ran", sessionId: "sess-1" });
    expect(order).toEqual(["session", "thread", "queue"]);
    expect(threads.createForSession).toHaveBeenCalledWith({
      employeeId: "emp-1",
      employeeVersionId: "v1",
      sessionId: "sess-1",
      principalKind: "system",
      sessionCapabilities: ["browser", "notify.send"],
      sessionResourceScope: "project:proj-42",
    });
  });

  it("(d1c) 会话锚点失败 → fail-closed：session 置 failed、不入队、不写审计、抛错", async () => {
    seedEmployee();
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);
    threads.createForSession.mockRejectedValue(
      new Error("agent_thread unavailable"),
    );

    await expect(service.execute(trigger)).rejects.toThrow(
      "agent_thread unavailable",
    );
    expect(sessions.finish).toHaveBeenCalledWith(
      "sess-1",
      "failed",
      expect.objectContaining({
        errorMessage: expect.stringContaining("agent_thread unavailable"),
      }),
    );
    expect(queue.add).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(d1d) 无 projectId 的员工：会话区间为 global", async () => {
    seedEmployee({ projectId: null });
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);
    await service.execute(trigger);
    expect(threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionResourceScope: "global" }),
    );
  });

  it("(d2) 版本 deprecated：跳过执行，不建会话、不入队、不写审计", async () => {
    seedEmployee();
    seedVersion({ status: "deprecated" });
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);

    const result = await service.execute(trigger);

    expect(result).toEqual({
      status: "skipped",
      skipReason: "version_not_published",
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(d3) 员工 archived：跳过执行，不建会话、不入队、不写审计", async () => {
    seedEmployee({ status: "archived" });
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);

    const result = await service.execute(trigger);

    expect(result).toEqual({
      status: "skipped",
      skipReason: "employee_not_published",
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(d4) 员工 draft：跳过执行，不建会话、不入队、不写审计", async () => {
    seedEmployee({ status: "draft" });
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);

    const result = await service.execute(trigger);

    expect(result).toEqual({
      status: "skipped",
      skipReason: "employee_not_published",
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(e) capability_set 含不存在 key：fail-closed 抛错，不建会话", async () => {
    seedEmployee();
    seedVersion({ capabilitySet: ["browser", "ghost_key"] });
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);

    await expect(service.execute(trigger)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(sessions.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("(e2) params.goal 缺省：用户目标回落「按岗位职责执行本次任务」", async () => {
    seedEmployee();
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);
    await service.execute({ ...trigger, params: {} });

    const ctx = sessions.create.mock.calls[0][0].context;
    expect(ctx.instruction).toBe("按岗位职责执行本次任务");
  });

  it("(e3) G1 补发追溯：missedPeriods/lastFiredAt/firedForSlot 快照进会话 context", async () => {
    seedEmployee();
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);

    await service.execute(trigger, {
      missedPeriods: 2,
      lastFiredAt: new Date("2026-06-15T11:58:00.000Z"),
      firedForSlot: new Date("2026-06-15T12:04:00.000Z"),
    });

    const ctx = sessions.create.mock.calls[0][0].context;
    expect(ctx.missedPeriods).toBe(2);
    expect(ctx.lastFiredAt).toBe("2026-06-15T11:58:00.000Z");
    expect(ctx.firedForSlot).toBe("2026-06-15T12:04:00.000Z");
  });

  it("(e4) 未传补发元数据：context 兜底 missedPeriods=0、时间戳 null", async () => {
    seedEmployee();
    seedVersion();
    repos.capabilityRepo.find.mockResolvedValue([
      { key: "browser" } as Capability,
    ]);
    await service.execute(trigger);

    const ctx = sessions.create.mock.calls[0][0].context;
    expect(ctx.missedPeriods).toBe(0);
    expect(ctx.lastFiredAt).toBeNull();
    expect(ctx.firedForSlot).toBeNull();
  });

  it("白名单：employee_run 只读集 + 唯一受控外发例外 notify.send，不含 write/delete/trigger 类工具", () => {
    const allow = SESSION_TOOL_ALLOWLIST.employee_run;
    expect(Array.isArray(allow)).toBe(true);
    const byName = new Map(ALL_AGENT_TOOL_SPECS.map((t) => [t.name, t]));
    /**
     * 受控写例外（**逐个点名**，不是「凡是 write 都放行」）：
     *   · notify.send —— P1.2 产品授权的唯一外发工具；
     *   · resolve_subordinate_decision —— P3-B 主管裁决，manager 身份只取会话
     *     快照、服务层强校验 L2 + 直接下属（模型参数不能指定 manager）。
     * 两者都先过能力求值，allow 才执行。新增例外必须同时改本表与 registry 注释；
     * 上一版只登记 notify.send，P3-B 落地后本断言失守（2026-12-15 实测：
     * tier=write 直接判红，说明它确实在守门）。
     */
    const controlledWrites = new Map<string, string>([
      ["notify.send", "P1.2 产品授权的唯一外发"],
      [
        "resolve_subordinate_decision",
        "P3-B 主管裁决（服务层校验 L2 + 直接下属）",
      ],
      // W38-1：无人值守员工要能声明「这一轮产出了哪些文件」。它只写声明行、
      // 不改业务状态，故与 notify.send 同列为受控写例外；放行不等于无条件执行
      // （write tier ⇒ 求 deliverable.declare，未授予即 fail-closed + 投影裁掉）。
      // 这一条此前漏登记，本口径因此**在 HEAD 上就是红的**（2026-12-26 实测：
      // 该 suite 在本轮改动之前同样 1 failed / 11 passed）；补登记而非放宽判据。
      ["present", "W38-1 无人值守产出声明（只写声明行）"],
    ]);
    for (const name of allow!) {
      const spec = byName.get(name);
      if (controlledWrites.has(name)) {
        expect(spec?.tier).toBe("write");
        continue;
      }
      expect(spec?.tier).toBe("read");
    }
    // 显式禁名：写/删除/触发/审批类一个都不得出现。
    const forbidden = [
      "trigger_task",
      "retry_execution",
      "kill_execution",
      "pause_task",
      "resume_task",
      "update_task",
      "delete_application",
      "delete_mutex_group",
      "create_application",
      "deploy_application",
      "approve_deployment",
    ];
    for (const name of forbidden) {
      expect(allow).not.toContain(name);
    }
  });
});
