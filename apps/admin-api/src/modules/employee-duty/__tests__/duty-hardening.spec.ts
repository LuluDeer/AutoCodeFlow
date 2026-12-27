import "reflect-metadata";
import { PATH_METADATA } from "@nestjs/common/constants";
import { Logger } from "@nestjs/common";
import { getQueueToken } from "@nestjs/bullmq";

import { ExtendEmployeeDutyHardening1790000000424 } from "../../../migrations/1790000000424-ExtendEmployeeDutyHardening";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AGENT_QUEUE_NAME } from "../../agent/runtime/agent.processor";
import {
  analyzeCharterDuplicateRisks,
  computeDutyOverlapScore,
  findDutyOverlaps,
} from "../duty-overlap.util";
import { EmployeeDutyController } from "../employee-duty.controller";
import { EmployeeDutyRunnerService } from "../employee-duty-runner.service";
import { EmployeeDutyService } from "../employee-duty.service";
import { EmployeeDutyCharter } from "../entities/employee-duty-charter.entity";
import { EmployeeDutyRun } from "../entities/employee-duty-run.entity";

const at = (minute = 0) => new Date(Date.UTC(2026, 0, 1, 12, minute));
const actor = { id: 7, username: "admin" };

describe("Migration 1790000000424-ExtendEmployeeDutyHardening", () => {
  it("up() 添加 6 列且 down() 对称逆序移除全部新增约束与列", async () => {
    const migration = new ExtendEmployeeDutyHardening1790000000424();
    expect(migration.name).toBe("ExtendEmployeeDutyHardening1790000000424");

    const upSqls: string[] = [];
    await migration.up({
      query: async (sql: string) => {
        upSqls.push(sql);
        return [];
      },
    } as never);

    const expectedColumns = [
      "max_work_items_per_round",
      "quiet_reply_enabled",
      "precheck_config_json",
      "consecutive_noop_runs",
      "noop_stepdown_threshold",
      "last_effectiveness_json",
    ];
    for (const col of expectedColumns) {
      expect(
        upSqls.some(
          (s) =>
            s.includes('ALTER TABLE "employee_duty_charters"') &&
            s.includes(`ADD COLUMN IF NOT EXISTS "${col}"`),
        ),
      ).toBe(true);
    }

    const downSqls: string[] = [];
    await migration.down({
      query: async (sql: string) => {
        downSqls.push(sql);
        return [];
      },
    } as never);

    for (const col of expectedColumns) {
      expect(
        downSqls.some(
          (s) =>
            s.includes('ALTER TABLE "employee_duty_charters"') &&
            s.includes(`DROP COLUMN IF EXISTS "${col}"`),
        ),
      ).toBe(true);
    }
    expect(
      downSqls.some((s) =>
        s.includes(
          'DROP CONSTRAINT IF EXISTS "chk_employee_duty_charters_max_work_items_per_round"',
        ),
      ),
    ).toBe(true);
  });
});

describe("Duty Overlap Detection (duty-overlap.util)", () => {
  const existingCharters = [
    {
      id: "ch-1",
      name: "订单队列积压与超时巡检",
      employeeId: "emp-1",
      scopeType: "queue" as const,
      scopeRef: "order-dispatch-queue",
      triggerConditions: { keywords: ["%timeout%", "%backlog%"] },
      actionConfig: {
        actionType: "create_work_item" as const,
        template: {
          title: "订单积压告警",
          summary: "监控订单队列超时与积压工单",
        },
      },
      enabled: true,
    },
    {
      id: "ch-2",
      name: "HR Onboarding Reminder",
      employeeId: "emp-2",
      scopeType: "project" as const,
      scopeRef: "hr-portal",
      triggerConditions: { keywords: ["onboarding", "welcome"] },
      actionConfig: { actionType: "notify" as const },
      enabled: true,
    },
    {
      id: "ch-3",
      name: "停用的旧订单巡检",
      employeeId: "emp-1",
      scopeType: "queue" as const,
      scopeRef: "order-dispatch-queue",
      triggerConditions: { keywords: ["timeout"] },
      actionConfig: { actionType: "notify" as const },
      enabled: false,
    },
  ];

  it("识别高重叠中英文职责，按相似度降序返回并带命中关键词", () => {
    const matches = findDutyOverlaps(
      {
        scopeType: "queue",
        scopeRef: "order-dispatch-queue",
        title: "订单队列超时积压告警",
        description: "检查订单积压工单",
        triggerCondition: "timeout backlog",
      },
      existingCharters,
    );

    expect(matches).toHaveLength(1);
    expect(matches[0].charterId).toBe("ch-1");
    expect(matches[0].score).toBeGreaterThanOrEqual(0.35);
    expect(matches[0].scopeOverlap).toBe(true);
    expect(matches[0].matchedKeywords).toEqual(
      expect.arrayContaining(["timeout", "backlog", "订单"]),
    );
  });

  it("同范围但主题与触发条件完全不相关时不误报（< 0.35）", () => {
    const score = computeDutyOverlapScore(
      {
        scopeType: "queue",
        scopeRef: "order-dispatch-queue",
        title: "Certificate Expiry Compliance Audit",
        description: "Check TLS rotation calendar",
        triggerCondition: "tls certificate",
      },
      existingCharters[0],
    );
    expect(score.score).toBeLessThan(0.35);
  });

  it("支持 excludeCharterId 排除自身及 includeDisabled 开关", () => {
    const excluded = findDutyOverlaps(
      {
        scopeType: "queue",
        scopeRef: "order-dispatch-queue",
        name: "订单队列积压与超时巡检",
        triggerConditions: { keywords: ["timeout"] },
      },
      existingCharters,
      { excludeCharterId: "ch-1", includeDisabled: true },
    );
    expect(excluded.map((m) => m.charterId)).toEqual(["ch-3"]);
  });

  it("analyzeCharterDuplicateRisks 统计两两重复风险对数", () => {
    const { totalDuplicatePairs, riskCountByCharterId } =
      analyzeCharterDuplicateRisks(existingCharters);
    expect(totalDuplicatePairs).toBe(1);
    expect(riskCountByCharterId.get("ch-1")).toBe(1);
    expect(riskCountByCharterId.get("ch-3")).toBe(1);
    expect(riskCountByCharterId.get("ch-2")).toBe(0);
  });
});

describe("EmployeeDutyRunnerService Hardening", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setupHardenedRunner(overrides: Partial<EmployeeDutyCharter> = {}) {
    const charter: EmployeeDutyCharter = Object.assign(
      new EmployeeDutyCharter(),
      {
        id: "c1",
        employeeId: "e1",
        name: "巡检",
        enabled: true,
        createdBy: 7,
        intervalMinutes: 30,
        cooldownMinutes: 0,
        maxRunsPerHour: 100,
        scopeType: "global_readonly",
        scopeRef: null,
        lastRunAt: null,
        actionConfig: { actionType: "create_work_item" },
        maxWorkItemsPerRound: 3,
        quietReplyEnabled: false,
        precheckConfig: null,
        consecutiveNoopRuns: 0,
        noopStepdownThreshold: 10,
        lastEffectiveness: null,
        ...overrides,
      },
    );
    const charters = [charter];
    const byId = (id: string) => charters.find((c) => c.id === id);
    const charterUpdate = jest.fn(
      async (where: { id: string }, patch: Partial<EmployeeDutyCharter>) => {
        const row = byId(where.id);
        if (row) Object.assign(row, patch);
        return { affected: row ? 1 : 0 };
      },
    );
    const charterRepo = {
      find: jest.fn(async () => charters.filter((c) => c.enabled)),
      findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
        byId(where.id),
      ),
      update: charterUpdate,
    };

    const runs: EmployeeDutyRun[] = [];
    const runRepo = {
      update: jest.fn(
        (
          { id, status }: Partial<EmployeeDutyRun>,
          patch: Partial<EmployeeDutyRun>,
        ) => {
          const row = runs.find((r) => r.id === id && r.status === status);
          if (row) Object.assign(row, patch);
        },
      ),
      findOne: ({
        where: { id, dedupeKey },
      }: {
        where: Partial<EmployeeDutyRun>;
      }) => runs.find((r) => (id ? r.id === id : r.dedupeKey === dedupeKey)),
    };

    const scan = jest.fn().mockResolvedValue([
      { id: "m1", objectName: "item-1" },
      { id: "m2", objectName: "item-2" },
    ]);
    const backlogCount = jest.fn().mockResolvedValue([{ count: 0 }]);
    const lookup = jest
      .fn()
      .mockResolvedValue([{ key: "check", label: "检查", enabled: true }]);
    const employees = jest.fn().mockResolvedValue([{ id: "e1" }]);

    const query = jest.fn(async (sql: string, args: unknown[]) => {
      if (sql.includes('UPDATE "employee_duty_charters"')) {
        const [id, time, cutoff] = args as string[];
        const row = byId(id);
        if (
          !row?.enabled ||
          (row.lastRunAt && row.lastRunAt >= new Date(cutoff))
        )
          return [[], 0];
        row.lastRunAt = new Date(time);
        return [[{ id }], 1];
      }
      if (sql.includes('FROM "employee_duty_runs"')) {
        const [id, since] = args as string[];
        return runs.filter(
          (r) =>
            r.charterId === id &&
            r.finishedAt &&
            r.finishedAt >= new Date(since),
        );
      }
      if (sql.includes('INSERT INTO "employee_duty_runs"')) {
        const a = args as string[];
        const [charterId, status, triggerSource, dedupeKey, summary, start] =
          sql.includes("'running'")
            ? [a[0], "running", a[1], a[2], null, a[3]]
            : a;
        if (runs.some((r) => r.dedupeKey === dedupeKey)) return [];
        const row = Object.assign(new EmployeeDutyRun(), {
          id: `run-${runs.length}`,
          charterId,
          status,
          triggerSource,
          dedupeKey,
          summary,
          startedAt: new Date(start!),
          finishedAt: status === "running" ? null : new Date(start!),
          matchedCount: 0,
          unitUsage: 0,
        });
        runs.push(row);
        return [row];
      }
      if (sql.includes("SELECT COUNT(*)::int")) return backlogCount(sql, args);
      if (sql.includes("FROM work_item")) return scan(sql, args);
      if (sql.includes('FROM "capabilities"')) return lookup(...args);
      throw new Error(`unexpected query: ${sql}`);
    });

    let wiSeq = 0;
    const storedWorkItems: Array<{
      id: string;
      employeeId: string;
      state: string;
      acceptanceCriteria: Record<string, unknown>;
      businessObjectName: string | null;
      createdAt: Date;
      updatedAt: Date;
    }> = [];
    const createWorkItem = jest.fn(
      async (dto: {
        employeeId?: string;
        acceptanceCriteria?: Record<string, unknown>;
      }) => {
        const id = `wi-${++wiSeq}`;
        const now = at(0);
        storedWorkItems.push({
          id,
          employeeId: dto?.employeeId ?? charter.employeeId,
          state: "created",
          acceptanceCriteria: dto?.acceptanceCriteria ?? {},
          businessObjectName: null,
          createdAt: now,
          updatedAt: now,
        });
        return {
          row: { id },
          deduped: false,
        };
      },
    );
    const listWorkItems = jest.fn(
      async (q: { employeeId?: string; page?: number; pageSize?: number }) => {
        const page = q.page ?? 1;
        const pageSize = q.pageSize ?? 100;
        const filtered = storedWorkItems.filter(
          (item) => !q.employeeId || item.employeeId === q.employeeId,
        );
        const start = (page - 1) * pageSize;
        return {
          data: filtered.slice(start, start + pageSize),
          total: filtered.length,
          page,
          pageSize,
        };
      },
    );
    const notify = jest.fn();
    const auditLog = jest.fn();
    const sessionCreate = jest.fn().mockResolvedValue({ id: "s1" });
    const queueAdd = jest.fn();
    const providers = new Map<unknown, unknown>([
      [AgentSessionService, { create: sessionCreate }],
      [getQueueToken(AGENT_QUEUE_NAME), { add: queueAdd }],
    ]);
    const dataSource = {
      query,
      getRepository: () => ({ find: employees }),
    };
    const moduleRef = { get: (key: unknown) => providers.get(key) };

    const runner = new EmployeeDutyRunnerService(
      charterRepo as never,
      runRepo as never,
      dataSource as never,
      { create: createWorkItem, list: listWorkItems } as never,
      { create: notify } as never,
      { getCurrent: jest.fn().mockResolvedValue([]) } as never,
      { isLeader: true } as never,
      moduleRef as never,
      { log: auditLog } as never,
      null,
    );

    return {
      runner,
      charter,
      runs,
      scan,
      backlogCount,
      createWorkItem,
      listWorkItems,
      storedWorkItems,
      notify,
      auditLog,
      charterUpdate,
      sessionCreate,
      queueAdd,
    };
  }

  it("maxWorkItemsPerRound=0 进入只读巡检模式：跳过所有工作项创建并写审计日志", async () => {
    const logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => {});
    const f = setupHardenedRunner({
      maxWorkItemsPerRound: 0,
      actionConfig: { actionType: "create_work_item" },
    });

    const outcome = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(outcome.run?.status).toBe("succeeded");
    expect(outcome.run?.unitUsage).toBe(0);
    expect(outcome.run?.summary).toContain("只读巡检模式");
    expect(f.createWorkItem).not.toHaveBeenCalled();
    expect(f.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee_duty.charter.work_item_capped",
        detail: expect.objectContaining({
          maxWorkItemsPerRound: 0,
          skippedCount: 2,
          readOnly: true,
        }),
      }),
    );
    expect(logSpy).toHaveBeenCalled();
    expect(f.charter.consecutiveNoopRuns).toBe(1);
  });

  it("perMatch 模式命中 10 条但 maxWorkItemsPerRound=3 时只建 3 条并优雅跳过 7 条", async () => {
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const f = setupHardenedRunner({
      maxWorkItemsPerRound: 3,
      actionConfig: {
        actionType: "create_work_item",
        params: { perMatch: true },
      },
    });
    f.scan.mockResolvedValueOnce(
      Array.from({ length: 10 }, (_, i) => ({
        id: `m-${i}`,
        objectName: `obj-${i}`,
      })),
    );

    const outcome = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(outcome.run?.status).toBe("succeeded");
    expect(f.createWorkItem).toHaveBeenCalledTimes(3);
    expect(outcome.run?.summary).toContain("跳过 7 条");
    expect(f.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee_duty.charter.work_item_capped",
        detail: expect.objectContaining({
          maxWorkItemsPerRound: 3,
          requestedCount: 10,
          createdCount: 3,
          skippedCount: 7,
        }),
      }),
    );
    expect(warnSpy).toHaveBeenCalled();
    expect(f.charter.consecutiveNoopRuns).toBe(0);
  });

  it("run_skill 将 maxWorkItemsPerRound 与 quietReplyEnabled 透传进会话上下文", async () => {
    const f = setupHardenedRunner({
      maxWorkItemsPerRound: 2,
      quietReplyEnabled: true,
      actionConfig: {
        actionType: "run_skill",
        target: { skillKey: "check" },
      },
    });
    await f.runner.runCharter("c1", "manual", null, at(0));
    expect(f.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          maxWorkItemsPerRound: 2,
          readOnlyPatrol: false,
          quietReplyEnabled: true,
          quietReplyMarker: "NO_REPLY",
        }),
      }),
    );
  });

  it("零 token 预检 http_health 返回 200 时跳过扫描与动作，静默收口 NO_REPLY 并累加 noop", async () => {
    const f = setupHardenedRunner({
      quietReplyEnabled: true,
      precheckConfig: {
        kind: "http_health",
        url: "https://93.184.216.34/health",
        timeoutMs: 1500,
      },
      actionConfig: { actionType: "notify" },
    });
    jest
      .spyOn(
        f.runner as unknown as {
          probeHttpHealth: () => Promise<{ status: number }>;
        },
        "probeHttpHealth",
      )
      .mockResolvedValueOnce({ status: 200 });

    const outcome = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(outcome.run?.status).toBe("succeeded");
    expect(outcome.run?.summary).toMatch(/^NO_REPLY:/);
    expect(f.scan).not.toHaveBeenCalled();
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.charter.consecutiveNoopRuns).toBe(1);
    expect(f.charter.lastEffectiveness).toEqual({
      patrolRounds: 1,
      actionableCount: 0,
      noopCount: 1,
      actionableRate: 0,
      kpiStatus: "healthy",
    });
  });

  it("零 token 预检 http_health 返回 503 时即便无待办也触发告警并清零 noop", async () => {
    const f = setupHardenedRunner({
      consecutiveNoopRuns: 4,
      precheckConfig: {
        kind: "http_health",
        url: "https://93.184.216.34/health",
      },
      actionConfig: { actionType: "notify" },
    });
    f.scan.mockResolvedValueOnce([]);
    jest
      .spyOn(
        f.runner as unknown as {
          probeHttpHealth: () => Promise<{ status: number }>;
        },
        "probeHttpHealth",
      )
      .mockResolvedValueOnce({ status: 503 });

    const outcome = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(outcome.run?.status).toBe("succeeded");
    expect(outcome.run?.matchedCount).toBe(1);
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(f.charter.consecutiveNoopRuns).toBe(0);
  });

  it("零 token 预检 http_health 遇到 SSRF 回环/元数据地址时 fail-closed 标记 failed", async () => {
    const f = setupHardenedRunner({
      precheckConfig: {
        kind: "http_health",
        url: "http://169.254.169.254/latest/meta-data/",
      },
    });
    const outcome = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(outcome.run?.status).toBe("failed");
    expect(f.scan).not.toHaveBeenCalled();
  });

  it("零 token 预检 backlog_threshold：积压 <= 阈值零成本跳过，超过阈值才执行动作", async () => {
    const f = setupHardenedRunner({
      precheckConfig: { kind: "backlog_threshold", maxBacklog: 5 },
      actionConfig: { actionType: "notify" },
    });
    f.backlogCount.mockResolvedValueOnce([{ count: 3 }]);
    const r1 = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(r1.run?.status).toBe("succeeded");
    expect(f.scan).not.toHaveBeenCalled();
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.charter.consecutiveNoopRuns).toBe(1);

    f.backlogCount.mockResolvedValueOnce([{ count: 8 }]);
    const r2 = await f.runner.runCharter("c1", "manual", null, at(5));
    expect(r2.run?.status).toBe("succeeded");
    expect(f.scan).toHaveBeenCalledTimes(1);
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(f.charter.consecutiveNoopRuns).toBe(0);
  });

  it("连续无发现达到 noopStepdownThreshold 时自动标记降级、发提醒并倍增巡检退避间隔", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const f = setupHardenedRunner({
      intervalMinutes: 30,
      noopStepdownThreshold: 2,
      actionConfig: { actionType: "notify" },
    });
    f.scan.mockResolvedValue([]);

    await f.runner.runCharter("c1", "manual", null, at(0));
    expect(f.charter.consecutiveNoopRuns).toBe(1);
    expect(f.charter.lastEffectiveness?.kpiStatus).toBe("healthy");

    await f.runner.runCharter("c1", "manual", null, at(5));
    expect(f.charter.consecutiveNoopRuns).toBe(2);
    expect(f.charter.lastEffectiveness?.kpiStatus).toBe("stepdown_recommended");
    expect(f.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "employee.duty.stepdown",
        severity: "info",
      }),
    );

    // 处于降级态：基础周期 30 分钟，倍增退避后 45 分钟尚未到期，60 分钟才到期
    const runSpy = jest
      .spyOn(f.runner, "runCharter")
      .mockResolvedValue({ run: null, claimed: false });
    await f.runner.scanDueCharters(at(45));
    expect(runSpy).not.toHaveBeenCalled();
    await f.runner.scanDueCharters(at(65));
    expect(runSpy).toHaveBeenCalledTimes(1);
  });

  it("P1-6 语义去重（聚合模式）：首次巡检即使 template.title 等于 match.objectName 也创建工作项；第二次巡检按既有未关闭工作项 ID 去重", async () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const incidentTitle = "Redis cluster latency > 500ms on prod-eu";
    const f = setupHardenedRunner({
      actionConfig: {
        actionType: "create_work_item",
        template: { title: incidentTitle },
        params: { semanticDedup: true },
      },
    });
    f.scan.mockResolvedValue([{ id: "match-1", objectName: incidentTitle }]);

    // (a) 首次运行：库内尚无未关闭工作项，即使 template.title === match.objectName 也必须正常创建
    jest.spyOn(Date, "now").mockReturnValue(at(0).getTime());
    const first = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(first.run?.status).toBe("succeeded");
    expect(f.createWorkItem).toHaveBeenCalledTimes(1);
    expect(first.run?.summary).toContain("已创建工作项 wi-1");
    expect(f.listWorkItems).toHaveBeenCalledWith({
      employeeId: "e1",
      page: 1,
      pageSize: 100,
    });

    // (b) 第二次运行（跨周期 bucket，标题词序微调但语义等价）：命中既有未关闭工作项 wi-1，不再新建
    f.charter.actionConfig = {
      actionType: "create_work_item",
      template: { title: "prod-eu Redis cluster latency > 500ms" },
      params: { semanticDedup: true },
    };
    jest.spyOn(Date, "now").mockReturnValue(at(60).getTime());
    const second = await f.runner.runCharter("c1", "manual", null, at(60));
    expect(second.run?.status).toBe("succeeded");
    expect(f.createWorkItem).toHaveBeenCalledTimes(1);
    expect(second.run?.summary).toContain("语义去重命中既有工作项 wi-1");
  });

  it("P1-6 语义去重（explicit workItems 模式）：首轮同批新建项实时并入去重池，次轮按既有未关闭工作项 ID 去重", async () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const titleA = "Database replica lag > 30s on billing-db";
    const titleAVariant = "billing-db Database replica lag > 30s";
    const f = setupHardenedRunner({
      maxWorkItemsPerRound: 5,
      actionConfig: {
        actionType: "create_work_item",
        params: {
          workItems: [{ title: titleA }, { title: titleAVariant }],
        },
      },
    });
    f.scan.mockResolvedValue([{ id: "match-db", objectName: titleA }]);

    // (a) 首轮：item 0 即使与 match.objectName 完全一致仍正常创建 wi-1；
    //     随后 wi-1 并入本轮去重池，item 1（语义重复）直接命中 wi-1 而不重复建单
    jest.spyOn(Date, "now").mockReturnValue(at(0).getTime());
    const first = await f.runner.runCharter("c1", "manual", null, at(0));
    expect(first.run?.status).toBe("succeeded");
    expect(f.createWorkItem).toHaveBeenCalledTimes(1);
    expect(first.run?.summary).toContain("已创建 1 条工作项 (wi-1)");
    expect(first.run?.summary).toContain("幂等命中 1 条");

    // (b) 次轮：this.workItems.list 返回既有 wi-1，两条均被语义去重命中 wi-1
    jest.spyOn(Date, "now").mockReturnValue(at(60).getTime());
    const second = await f.runner.runCharter("c1", "manual", null, at(60));
    expect(second.run?.status).toBe("succeeded");
    expect(f.createWorkItem).toHaveBeenCalledTimes(1);
    expect(second.run?.summary).toContain("幂等命中 2 条");
  });
});

describe("EmployeeDutyService Hardening & Controller Route Ordering", () => {
  it("POST /check-overlap 与 GET /effectiveness 均声明在动态路由 :id 之前", () => {
    const methods = Object.getOwnPropertyNames(
      EmployeeDutyController.prototype,
    ).filter((k) => k !== "constructor");
    const routeOrder = methods.map((m) => ({
      method: m,
      path: Reflect.getMetadata(
        PATH_METADATA,
        (EmployeeDutyController.prototype as unknown as Record<string, object>)[
          m
        ],
      ),
    }));
    const checkIdx = routeOrder.findIndex((r) => r.path === "check-overlap");
    const effIdx = routeOrder.findIndex((r) => r.path === "effectiveness");
    const paramIdx = routeOrder.findIndex(
      (r) => typeof r.path === "string" && r.path.startsWith(":id"),
    );

    expect(checkIdx).toBeGreaterThanOrEqual(0);
    expect(effIdx).toBeGreaterThanOrEqual(0);
    expect(paramIdx).toBeGreaterThan(checkIdx);
    expect(paramIdx).toBeGreaterThan(effIdx);
  });

  it("create() 拒绝 SSRF 预检地址；checkOverlap() 与 getEffectiveness() 返回真实统计与重复风险", async () => {
    const store: EmployeeDutyCharter[] = [
      Object.assign(new EmployeeDutyCharter(), {
        id: "c-a",
        name: "订单超时积压值守",
        employeeId: "emp-1",
        scopeType: "queue",
        scopeRef: "order-q",
        intervalMinutes: 15,
        triggerConditions: { keywords: ["timeout", "backlog"] },
        actionConfig: { actionType: "create_work_item" },
        cooldownMinutes: 5,
        maxRunsPerHour: 10,
        budgetQuotaLimit: null,
        maxWorkItemsPerRound: 3,
        quietReplyEnabled: true,
        precheckConfig: { kind: "backlog_threshold", maxBacklog: 2 },
        consecutiveNoopRuns: 12,
        noopStepdownThreshold: 10,
        lastEffectiveness: {
          patrolRounds: 20,
          actionableCount: 1,
          noopCount: 19,
          actionableRate: 0.05,
          kpiStatus: "stepdown_recommended",
        },
        enabled: true,
        version: 1,
        lastRunAt: at(0),
        createdBy: 7,
        updatedBy: 7,
      }),
      Object.assign(new EmployeeDutyCharter(), {
        id: "c-b",
        name: "订单积压超时巡检备份",
        employeeId: "emp-2",
        scopeType: "queue",
        scopeRef: "order-q",
        intervalMinutes: 30,
        triggerConditions: { keywords: ["timeout", "backlog"] },
        actionConfig: { actionType: "notify" },
        cooldownMinutes: 10,
        maxRunsPerHour: 10,
        budgetQuotaLimit: null,
        maxWorkItemsPerRound: 3,
        quietReplyEnabled: false,
        precheckConfig: null,
        consecutiveNoopRuns: 0,
        noopStepdownThreshold: 10,
        lastEffectiveness: {
          patrolRounds: 10,
          actionableCount: 6,
          noopCount: 4,
          actionableRate: 0.6,
          kpiStatus: "healthy",
        },
        enabled: true,
        version: 1,
        lastRunAt: at(0),
        createdBy: 7,
        updatedBy: 7,
      }),
    ];

    const charterRepo = {
      find: jest.fn(async () => store),
      findOne: jest.fn(
        async ({ where }: { where: { id: string } }) =>
          store.find((c) => c.id === where.id) ?? null,
      ),
      create: (p: Partial<EmployeeDutyCharter>) =>
        Object.assign(new EmployeeDutyCharter(), p),
      insert: jest.fn(async (e: EmployeeDutyCharter) => {
        e.id = "c-new";
        store.push(e);
        return { identifiers: [{ id: e.id }] };
      }),
    };
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("FROM employee WHERE")) return [{ id: "emp-1" }];
        if (sql.includes('FROM "employee_duty_runs"')) {
          return [
            {
              charterId: "c-a",
              patrolRounds: 20,
              actionableCount: 1,
              noopCount: 19,
            },
            {
              charterId: "c-b",
              patrolRounds: 10,
              actionableCount: 6,
              noopCount: 4,
            },
          ];
        }
        return [];
      }),
    };
    const service = new EmployeeDutyService(
      charterRepo as never,
      { find: jest.fn(), findAndCount: jest.fn(), delete: jest.fn() } as never,
      dataSource as never,
      { runCharter: jest.fn() } as never,
      null,
      null,
    );

    // SSRF 防护：内网/回环 URL 在保存期即被拒
    await expect(
      service.create(
        {
          name: "坏预检",
          employeeId: "emp-1",
          scopeType: "global_readonly",
          intervalMinutes: 15,
          actionConfig: { actionType: "notify" },
          precheckConfig: {
            kind: "http_health",
            url: "http://127.0.0.1:8080/health",
          },
        },
        actor,
      ),
    ).rejects.toThrow();

    // 重叠检测
    const overlap = await service.checkOverlap({
      scopeType: "queue",
      scopeRef: "order-q",
      name: "订单积压超时巡检",
      triggerConditions: { keywords: ["timeout"] },
    });
    expect(overlap.hasOverlap).toBe(true);
    expect(overlap.candidates.length).toBe(2);

    // 效能与重复风险汇总
    const summary = await service.getEffectiveness({ windowDays: 30 });
    expect(summary.totalCharters).toBe(2);
    expect(summary.patrolRounds).toBe(30);
    expect(summary.actionableCount).toBe(7);
    expect(summary.noopCount).toBe(23);
    expect(summary.actionableRate).toBe(0.2333);
    expect(summary.consecutiveNoopRuns).toBe(12);
    expect(summary.stepdownRecommended).toBe(true);
    expect(summary.stepdownRecommendedCount).toBe(1);
    expect(summary.duplicateRiskCount).toBe(1);
    expect(summary.items.find((i) => i.charterId === "c-a")).toMatchObject({
      stepdownRecommended: true,
      kpiStatus: "stepdown_recommended",
      duplicateRiskCount: 1,
      hasPrecheck: true,
      quietReplyEnabled: true,
    });
  });
});
