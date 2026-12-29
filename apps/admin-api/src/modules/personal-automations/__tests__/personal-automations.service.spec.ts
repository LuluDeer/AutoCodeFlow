/* ALLOW: Wave 42 AUTO-1 个人自动化服务回归用例集中在同一 spec，共享假仓库/假时钟夹具；拆分需先抽共享夹具，属独立测试重构任务。 */
import { createHash } from "node:crypto";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { PersonalAutomationsService } from "../personal-automations.service";
import { PersonalAutomationCooldownStore } from "../personal-automation-cooldown.store";
import { PersonalAutomationsError } from "../personal-automations.errors";
import { PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX } from "../personal-automations.constants";
import { ListPersonalAutomationRunsQueryDto } from "../dto/list-personal-automation-runs-query.dto";
import type { PersonalAutomationActionRunnerService } from "../personal-automation-action-runner.service";
import type { LoopGuardService } from "../../loop-guard/loop-guard.service";
import {
  PersonalAutomation,
  type PersonalAutomationActionConfig,
  type PersonalAutomationActionType,
  type PersonalAutomationTriggerConfig,
  type PersonalAutomationTriggerType,
} from "../entities/personal-automation.entity";
import {
  PersonalAutomationRun,
  type PersonalAutomationRunStatus,
} from "../entities/personal-automation-run.entity";

/**
 * W7-10 个人自动化规则服务单测（内存替身 repo + 可选通知 / 审计替身，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 规则 CRUD 与列表倒序；本人隔离（非本人一律 404）；
 *  (b) 每用户 50 条上限；
 *  (c) 触发类型 / 动作类型白名单与严格 5 字段 cron 校验；
 *  (d) toggle 启停与并发状态冲突；
 *  (e) 手动 run：record 成功、notify 成功 / 失败 / 服务缺失均落 run 且不抛；
 *  (f) dispatchEvent 仅匹配 owner + enabled + triggerType；
 *  (g) 运行记录分页、状态过滤与本人隔离；
 *  (h) 六个错误码状态映射。
 */

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const AUTO_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";
const baseDate = new Date("2026-12-24T10:00:00Z");

function seedAutomation(
  overrides: Partial<PersonalAutomation> = {},
): PersonalAutomation {
  return {
    id: AUTO_ID,
    name: "任务失败记录",
    description: null,
    ownerUserId: String(ALICE.id),
    triggerType: "task_failed" as PersonalAutomationTriggerType,
    triggerConfig: {} as PersonalAutomationTriggerConfig,
    actionType: "record" as PersonalAutomationActionType,
    actionConfig: {} as PersonalAutomationActionConfig,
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

function seedRun(
  overrides: Partial<PersonalAutomationRun> = {},
): PersonalAutomationRun {
  return {
    id: RUN_ID,
    automationId: AUTO_ID,
    ownerUserId: String(ALICE.id),
    triggerType: "task_failed",
    actionType: "record",
    status: "ok" as PersonalAutomationRunStatus,
    detail: "recorded",
    payload: {},
    sessionId: null,
    startedAt: baseDate,
    finishedAt: baseDate,
    createdAt: baseDate,
    ...overrides,
  };
}

function matches(
  where: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    return row[key] === value;
  });
}

function sortRows<T extends Record<string, unknown>>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, dir] of entries) {
      const av = a[key];
      const bv = b[key];
      let cmp = 0;
      if (av instanceof Date && bv instanceof Date) {
        cmp = av.getTime() - bv.getTime();
      } else if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else {
        cmp = String(av ?? "").localeCompare(String(bv ?? ""));
      }
      if (cmp !== 0) return dir === "DESC" ? -cmp : cmp;
    }
    return 0;
  });
}

function makeAutomationsRepo(source: PersonalAutomation[]) {
  const rows = source.map((row) => ({
    ...row,
    triggerConfig: { ...row.triggerConfig },
    actionConfig: { ...row.actionConfig },
  }));
  const repo: any = {
    rows,
    find: jest.fn(async ({ where, order }: any) =>
      sortRows(
        rows.filter((row) => matches(where, row)),
        order,
      ),
    ),
    findOne: jest.fn(
      async ({ where }: any) => rows.find((row) => matches(where, row)) ?? null,
    ),
    count: jest.fn(
      async ({ where }: any) =>
        rows.filter((row) => matches(where, row)).length,
    ),
    insert: jest.fn(async (row: PersonalAutomation) => {
      rows.push(row);
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of rows) {
        if (!matches(where, row)) continue;
        for (const [key, value] of Object.entries(patch)) {
          if (typeof value === "function") {
            if (key === "runCount") {
              row.runCount = (row.runCount ?? 0) + 1;
            } else {
              (row as any)[key] = value();
            }
          } else {
            (row as any)[key] = value;
          }
        }
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (where: any) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(where, rows[i])) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return repo;
}

function makeRunsRepo(source: PersonalAutomationRun[]) {
  const rows = source.map((row) => ({ ...row }));
  const repo: any = {
    rows,
    insert: jest.fn(async (row: PersonalAutomationRun) => {
      rows.push(row);
      return { identifiers: [{ id: row.id }] };
    }),
    findAndCount: jest.fn(async ({ where, order, skip, take }: any) => {
      const matched = rows.filter((row) => matches(where, row));
      const sorted = sortRows(matched, order);
      const start = skip ?? 0;
      const end = take === undefined ? sorted.length : start + take;
      return [sorted.slice(start, end), matched.length] as const;
    }),
    delete: jest.fn(async (where: any) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(where, rows[i])) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return repo;
}

function makeService(
  opts: {
    automations?: PersonalAutomation[];
    runs?: PersonalAutomationRun[];
    notifications?: { create: jest.Mock } | null;
    audit?: { log: jest.Mock } | null;
    cooldownStore?: PersonalAutomationCooldownStore | null;
    loopGuard?: LoopGuardService | null;
    actionRunner?: PersonalAutomationActionRunnerService | null;
  } = {},
) {
  const automationsRepo = makeAutomationsRepo(opts.automations ?? []);
  const runsRepo = makeRunsRepo(opts.runs ?? []);
  const notifications =
    opts.notifications === undefined
      ? { create: jest.fn(async () => ({ id: "notif-1" })) }
      : opts.notifications;
  const audit =
    opts.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : opts.audit;
  const manager = {
    transaction: jest.fn(async (work: (em: any) => Promise<unknown>) => {
      const em = {
        delete: jest.fn(
          async (entity: unknown, where: Record<string, unknown>) => {
            if (entity === PersonalAutomationRun) {
              return runsRepo.delete(where);
            }
            if (entity === PersonalAutomation) {
              return automationsRepo.delete(where);
            }
            return { affected: 0 };
          },
        ),
      };
      return work(em);
    }),
  };
  automationsRepo.manager = manager;
  const service = new PersonalAutomationsService(
    automationsRepo as never,
    runsRepo as never,
    notifications as never,
    audit as never,
    opts.cooldownStore === undefined ? null : opts.cooldownStore,
    opts.loopGuard === undefined ? null : opts.loopGuard,
    opts.actionRunner === undefined ? null : opts.actionRunner,
  );
  return { service, automationsRepo, runsRepo, notifications, audit, manager };
}

/** 读取通知 mock 首次调用的 payload（jest.Mock 无泛型时 calls 推断为空元组）。 */
function firstNotifyPayload(mock: jest.Mock): Record<string, unknown> {
  const calls = mock.mock.calls as unknown as Array<
    [{ payload: Record<string, unknown> }]
  >;
  return calls[0][0].payload;
}

/** 构造运行记录查询 DTO（PageQueryDto 的 page/pageSize 有默认值，需实例化补齐类型）。 */
function runsQuery(
  patch: Partial<ListPersonalAutomationRunsQueryDto> = {},
): ListPersonalAutomationRunsQueryDto {
  return Object.assign(new ListPersonalAutomationRunsQueryDto(), patch);
}

/** 断言抛出的稳定码与 HTTP 状态（HttpException 用 getStatus 取码）。 */
async function expectAppError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("PersonalAutomationsService", () => {
  it("创建规则：默认启用、归属当前用户，列表仅返回本人且 createdAt 倒序", async () => {
    const older = seedAutomation({
      id: OTHER_ID,
      name: "旧规则",
      createdAt: new Date("2026-12-23T10:00:00Z"),
    });
    const bobRule = seedAutomation({
      id: "44444444-4444-4444-8444-444444444444",
      ownerUserId: String(BOB.id),
      name: "Bob 规则",
    });
    const { service, automationsRepo, audit } = makeService({
      automations: [older, bobRule],
    });

    const created = await service.create(ALICE, {
      name: "  失败即记录  ",
      description: "  描述  ",
      triggerType: "manual",
      actionType: "record",
    });
    expect(created).toMatchObject({
      name: "失败即记录",
      description: "描述",
      ownerUserId: String(ALICE.id),
      triggerType: "manual",
      triggerConfig: {},
      actionType: "record",
      actionConfig: {},
      enabled: true,
      lastRunAt: null,
      runCount: 0,
    });
    expect(automationsRepo.rows).toHaveLength(3);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "personal_automation.create",
        resource: "personal_automation",
        resourceId: created.id,
        userId: ALICE.id,
      }),
    );

    const list = await service.list(ALICE);
    expect(list.items.map((item) => item.id)).toEqual([created.id, OTHER_ID]);
    expect(list.items.every((item) => item.ownerUserId === "2")).toBe(true);

    const bobList = await service.list(BOB);
    expect(bobList.items.map((item) => item.id)).toEqual([bobRule.id]);
  });

  it("本人隔离：非本人读 / 改 / 启停 / 删 / 执行 / 查运行记录一律 404", async () => {
    const { service, automationsRepo, runsRepo } = makeService({
      automations: [seedAutomation()],
      runs: [seedRun()],
    });

    await expectAppError(
      service.get(BOB, AUTO_ID),
      "PERSONAL_AUTOMATION_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.update(BOB, AUTO_ID, { name: "篡改" }),
      "PERSONAL_AUTOMATION_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.toggle(BOB, AUTO_ID, { enabled: false }),
      "PERSONAL_AUTOMATION_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.remove(BOB, AUTO_ID),
      "PERSONAL_AUTOMATION_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.run(BOB, AUTO_ID),
      "PERSONAL_AUTOMATION_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.listRunsForAutomation(BOB, AUTO_ID, runsQuery()),
      "PERSONAL_AUTOMATION_NOT_FOUND",
      404,
    );
    expect(automationsRepo.rows[0].name).toBe("任务失败记录");
    expect(automationsRepo.rows[0].enabled).toBe(true);
    expect(runsRepo.rows).toHaveLength(1);

    const own = await service.get(ALICE, AUTO_ID);
    expect(own.id).toBe(AUTO_ID);
  });

  it("更新规则：字段缺省保留旧值，生效类型 / 配置重新校验并落库", async () => {
    const { service, automationsRepo, audit } = makeService({
      automations: [seedAutomation()],
    });

    const updated = await service.update(ALICE, AUTO_ID, {
      name: "  新名称  ",
      description: "  新描述  ",
      triggerType: "schedule",
      triggerConfig: { cron: "*/5 * * * *" },
      actionType: "notify",
      actionConfig: { title: "  标题  ", body: "  正文  " },
    });
    expect(updated).toMatchObject({
      name: "新名称",
      description: "新描述",
      triggerType: "schedule",
      triggerConfig: { cron: "*/5 * * * *" },
      actionType: "notify",
      actionConfig: { title: "标题", body: "正文" },
    });
    expect(automationsRepo.rows[0]).toMatchObject({
      name: "新名称",
      triggerType: "schedule",
      triggerConfig: { cron: "*/5 * * * *" },
      actionType: "notify",
      actionConfig: { title: "标题", body: "正文" },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "personal_automation.update" }),
    );

    // 只改 description 时保留其余字段。
    const partial = await service.update(ALICE, AUTO_ID, {
      description: null,
    });
    expect(partial.name).toBe("新名称");
    expect(partial.triggerType).toBe("schedule");
    expect(partial.description).toBeNull();
  });

  it("更新规则：员工会话绑定规则改 cron 保留 prompt/快照，禁止改成非 schedule", async () => {
    const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const snapshot = {
      sessionId,
      sessionKind: "employee_chat",
      employeeId: null,
      projectId: null,
      capturedAt: baseDate.toISOString(),
    };
    const { service, automationsRepo } = makeService({
      automations: [
        seedAutomation({
          employeeSessionId: sessionId,
          triggerType: "schedule" as PersonalAutomationTriggerType,
          triggerConfig: {
            cron: "*/5 * * * *",
            prompt: "回流提示",
            employeeScheduleSnapshot: snapshot,
          } as PersonalAutomationTriggerConfig,
        }),
      ],
    });

    await service.update(ALICE, AUTO_ID, {
      triggerConfig: { cron: "0 * * * *" },
    });
    expect(automationsRepo.rows[0].triggerConfig).toEqual({
      cron: "0 * * * *",
      prompt: "回流提示",
      employeeScheduleSnapshot: snapshot,
    });
    expect(automationsRepo.rows[0].employeeSessionId).toBe(sessionId);

    await expectAppError(
      service.update(ALICE, AUTO_ID, { triggerType: "manual" }),
      "PERSONAL_AUTOMATION_INVALID_TRIGGER",
      400,
    );
  });

  it("删除规则：事务内删除 runs 与规则，保留其他规则运行记录", async () => {
    const otherRun = seedRun({
      id: "55555555-5555-4555-8555-555555555555",
      automationId: OTHER_ID,
    });
    const { service, automationsRepo, runsRepo, manager, audit } = makeService({
      automations: [
        seedAutomation(),
        seedAutomation({ id: OTHER_ID, name: "另一条" }),
      ],
      runs: [seedRun(), otherRun],
    });

    await service.remove(ALICE, AUTO_ID);
    expect(manager.transaction).toHaveBeenCalledTimes(1);
    expect(automationsRepo.rows.map((row) => row.id)).toEqual([OTHER_ID]);
    expect(runsRepo.rows.map((row) => row.id)).toEqual([otherRun.id]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "personal_automation.delete",
        resource: "personal_automation",
        resourceId: AUTO_ID,
      }),
    );
  });

  it("每用户最多 50 条：超限 409 LIMIT_EXCEEDED，其他用户不受影响", async () => {
    const many = Array.from({ length: 50 }, (_, index) =>
      seedAutomation({
        id: `auto-${index}`,
        name: `规则 ${index}`,
      }),
    );
    const { service } = makeService({ automations: many });

    await expectAppError(
      service.create(ALICE, {
        name: "第 51 条",
        triggerType: "manual",
        actionType: "record",
      }),
      "PERSONAL_AUTOMATION_LIMIT_EXCEEDED",
      409,
    );

    const bobCreated = await service.create(BOB, {
      name: "Bob 第一条",
      triggerType: "manual",
      actionType: "record",
    });
    expect(bobCreated.ownerUserId).toBe(String(BOB.id));
  });

  it("触发类型 / 动作类型白名单与配置校验", async () => {
    const { service, automationsRepo } = makeService();

    await expectAppError(
      service.create(ALICE, {
        name: "坏触发",
        triggerType: "unknown_trigger",
        actionType: "record",
      }),
      "PERSONAL_AUTOMATION_INVALID_TRIGGER",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "schedule 缺 cron",
        triggerType: "schedule",
        triggerConfig: {},
        actionType: "record",
      }),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "schedule 段数不对",
        triggerType: "schedule",
        triggerConfig: { cron: "* * *" },
        actionType: "record",
      }),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "坏动作",
        triggerType: "manual",
        actionType: "exec_shell",
      }),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "坏动作配置",
        triggerType: "manual",
        actionType: "notify",
        actionConfig: { title: 123 as unknown as string },
      }),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );
    expect(automationsRepo.rows).toHaveLength(0);

    const fiveSegment = await service.create(ALICE, {
      name: "5 段 cron",
      triggerType: "schedule",
      triggerConfig: { cron: "*/5 * * * *" },
      actionType: "record",
      actionConfig: { title: "会被归一化为空" },
    });
    expect(fiveSegment.triggerConfig).toEqual({ cron: "*/5 * * * *" });
    expect(fiveSegment.actionConfig).toEqual({});

    // 6 段 cron / 越界字段均拒绝（本轮只接受 5 字段标准 cron）。
    await expectAppError(
      service.create(ALICE, {
        name: "6 段 cron",
        triggerType: "schedule",
        triggerConfig: { cron: "0 */5 * * * *" },
        actionType: "record",
      }),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "越界 cron",
        triggerType: "schedule",
        triggerConfig: { cron: "60 * * * *" },
        actionType: "record",
      }),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );

    // 更新切到 schedule 时，沿用旧配置缺 cron → 400。
    await expectAppError(
      service.update(ALICE, fiveSegment.id, {
        triggerType: "schedule",
        triggerConfig: {},
      }),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );
    await expectAppError(
      service.update(ALICE, fiveSegment.id, { actionType: "bad" }),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );
  });

  it("toggle 启停：条件写更新 enabled；并发未命中 409 INVALID_STATE", async () => {
    const { service, automationsRepo, audit } = makeService({
      automations: [seedAutomation({ enabled: true })],
    });

    const disabled = await service.toggle(ALICE, AUTO_ID, { enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(automationsRepo.rows[0].enabled).toBe(false);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "personal_automation.toggle",
        detail: { enabled: false },
      }),
    );

    const enabled = await service.toggle(ALICE, AUTO_ID, { enabled: true });
    expect(enabled.enabled).toBe(true);
    expect(automationsRepo.rows[0].enabled).toBe(true);

    automationsRepo.update.mockResolvedValueOnce({ affected: 0 });
    await expectAppError(
      service.toggle(ALICE, AUTO_ID, { enabled: false }),
      "PERSONAL_AUTOMATION_INVALID_STATE",
      409,
    );
  });

  it("手动 run（record）：写 ok run、detail=recorded，原子递增 runCount 并刷新 lastRunAt", async () => {
    const { service, automationsRepo, runsRepo, audit } = makeService({
      automations: [seedAutomation({ actionType: "record" })],
    });

    const run = await service.run(ALICE, AUTO_ID);
    expect(run).toMatchObject({
      automationId: AUTO_ID,
      ownerUserId: String(ALICE.id),
      triggerType: "task_failed",
      actionType: "record",
      status: "ok",
      detail: "recorded",
      payload: { source: "manual" },
    });
    expect(runsRepo.rows).toHaveLength(1);
    expect(automationsRepo.rows[0].runCount).toBe(1);
    expect(automationsRepo.rows[0].lastRunAt).toBeInstanceOf(Date);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "personal_automation.run",
        resource: "personal_automation",
        resourceId: AUTO_ID,
        detail: expect.objectContaining({
          status: "ok",
          source: "manual",
        }),
      }),
    );

    await service.run(ALICE, AUTO_ID);
    expect(automationsRepo.rows[0].runCount).toBe(2);
    expect(runsRepo.rows).toHaveLength(2);
  });

  it("手动 run（notify）：成功写站内通知；失败 / 服务缺失记 failed 但不抛", async () => {
    const okNotifications = {
      create: jest.fn(async () => ({ id: "notif-1" })),
    };
    const ok = makeService({
      automations: [
        seedAutomation({
          actionType: "notify",
          actionConfig: { title: "告警标题", body: "告警正文" },
        }),
      ],
      notifications: okNotifications,
    });

    const okRun = await ok.service.run(ALICE, AUTO_ID);
    expect(okRun.status).toBe("ok");
    expect(okRun.detail).toBe("notified");
    expect(okNotifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ALICE.id,
        kind: "personal_automation.notify",
        summary: "告警标题",
        payload: expect.objectContaining({
          automationId: AUTO_ID,
          automationName: "任务失败记录",
          title: "告警标题",
          body: "告警正文",
          event: { source: "manual" },
        }),
      }),
    );
    expect(ok.automationsRepo.rows[0].runCount).toBe(1);

    const failingNotifications = {
      create: jest.fn(async () => {
        throw new Error("notify boom");
      }),
    };
    const failed = makeService({
      automations: [seedAutomation({ actionType: "notify" })],
      notifications: failingNotifications,
    });
    const failedRun = await failed.service.run(ALICE, AUTO_ID);
    expect(failedRun.status).toBe("failed");
    expect(failedRun.detail).toContain("notify boom");
    expect(failed.runsRepo.rows).toHaveLength(1);
    expect(failed.automationsRepo.rows[0].runCount).toBe(1);

    const missing = makeService({
      automations: [seedAutomation({ actionType: "notify" })],
      notifications: null,
    });
    const missingRun = await missing.service.run(ALICE, AUTO_ID);
    expect(missingRun.status).toBe("failed");
    expect(missingRun.detail).toContain("notification service unavailable");
    expect(missing.runsRepo.rows).toHaveLength(1);
    expect(missing.automationsRepo.rows[0].runCount).toBe(1);
  });

  it("dispatchEvent：仅匹配本人 enabled 且 triggerType 相同的规则，失败不抛", async () => {
    const r1 = "11111111-1111-4111-8111-111111111111";
    const r2 = "22222222-2222-4222-8222-222222222222";
    const r3 = "33333333-3333-4333-8333-333333333333";
    const r4 = "44444444-4444-4444-8444-444444444444";
    const r5 = "55555555-5555-4555-8555-555555555555";
    const notifications = { create: jest.fn(async () => ({ id: "notif-1" })) };
    const { service, automationsRepo, runsRepo } = makeService({
      automations: [
        seedAutomation({ id: r1, name: "r1", actionType: "record" }),
        seedAutomation({ id: r2, name: "r2", actionType: "notify" }),
        seedAutomation({
          id: r3,
          name: "r3",
          enabled: false,
          actionType: "record",
        }),
        seedAutomation({
          id: r4,
          name: "r4",
          triggerType: "mention",
          actionType: "record",
        }),
        seedAutomation({
          id: r5,
          name: "r5",
          ownerUserId: String(BOB.id),
          actionType: "record",
        }),
      ],
      notifications,
    });

    const result = await service.dispatchEvent(
      String(ALICE.id),
      "task_failed",
      { taskId: "task-1" },
    );
    expect(result.matched).toBe(2);
    expect(result.runs).toHaveLength(2);
    expect(result.runs.map((run) => run.automationId)).toEqual([r1, r2]);
    expect(result.runs.every((run) => run.status === "ok")).toBe(true);
    expect(result.runs.every((run) => run.payload.taskId === "task-1")).toBe(
      true,
    );
    expect(runsRepo.rows).toHaveLength(2);
    expect(notifications.create).toHaveBeenCalledTimes(1);
    expect(automationsRepo.rows.find((row) => row.id === r1)?.runCount).toBe(1);
    expect(automationsRepo.rows.find((row) => row.id === r2)?.runCount).toBe(1);
    expect(automationsRepo.rows.find((row) => row.id === r3)?.runCount).toBe(0);
    expect(automationsRepo.rows.find((row) => row.id === r4)?.runCount).toBe(0);
    expect(automationsRepo.rows.find((row) => row.id === r5)?.runCount).toBe(0);

    const unknown = await service.dispatchEvent(
      String(ALICE.id),
      "not_a_trigger",
      {},
    );
    expect(unknown).toEqual({ matched: 0, runs: [] });

    const failing = makeService({
      automations: [seedAutomation({ id: r2, actionType: "notify" })],
      notifications: {
        create: jest.fn(async () => {
          throw new Error("dispatch notify failed");
        }),
      },
    });
    const failedResult = await failing.service.dispatchEvent(
      String(ALICE.id),
      "task_failed",
      {},
    );
    expect(failedResult.matched).toBe(1);
    expect(failedResult.runs[0].status).toBe("failed");
    expect(failedResult.runs[0].detail).toContain("dispatch notify failed");
  });

  it("dispatchEvent · matchesTriggerConfig：taskId 过滤，空配置全匹配", async () => {
    const matching = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const unfiltered = "33333333-3333-4333-8333-333333333333";
    const { service, runsRepo } = makeService({
      automations: [
        seedAutomation({
          id: matching,
          triggerType: "task_failed",
          triggerConfig: {
            taskId: "task-42",
          } as PersonalAutomationTriggerConfig,
        }),
        seedAutomation({
          id: other,
          triggerType: "task_failed",
          triggerConfig: {
            taskId: "task-99",
          } as PersonalAutomationTriggerConfig,
        }),
        seedAutomation({
          id: unfiltered,
          triggerType: "task_failed",
          triggerConfig: {} as PersonalAutomationTriggerConfig,
        }),
      ],
    });

    const hit = await service.dispatchEvent(String(ALICE.id), "task_failed", {
      taskId: "task-42",
    });
    expect(hit.matched).toBe(2);
    expect(hit.runs.map((r) => r.automationId)).toEqual([matching, unfiltered]);

    const miss = await service.dispatchEvent(String(ALICE.id), "task_failed", {
      taskId: "task-7",
    });
    expect(miss.matched).toBe(1);
    expect(miss.runs.map((r) => r.automationId)).toEqual([unfiltered]);

    const noTaskId = await service.dispatchEvent(
      String(ALICE.id),
      "task_failed",
      {},
    );
    expect(noTaskId.matched).toBe(1);
    expect(noTaskId.runs.map((r) => r.automationId)).toEqual([unfiltered]);
    expect(runsRepo.rows).toHaveLength(4);
  });

  it("dispatchEvent · matchesTriggerConfig：approval_pending 按 projectId 过滤", async () => {
    const matching = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const unfiltered = "33333333-3333-4333-8333-333333333333";
    const { service } = makeService({
      automations: [
        seedAutomation({
          id: matching,
          triggerType: "approval_pending",
          triggerConfig: {
            projectId: "proj-1",
          } as PersonalAutomationTriggerConfig,
        }),
        seedAutomation({
          id: other,
          triggerType: "approval_pending",
          triggerConfig: {
            projectId: "proj-2",
          } as PersonalAutomationTriggerConfig,
        }),
        seedAutomation({
          id: unfiltered,
          triggerType: "approval_pending",
          triggerConfig: {} as PersonalAutomationTriggerConfig,
        }),
      ],
    });

    const hit = await service.dispatchEvent(
      String(ALICE.id),
      "approval_pending",
      { projectId: "  proj-1  " },
    );
    expect(hit.matched).toBe(2);
    expect(hit.runs.map((r) => r.automationId)).toEqual([matching, unfiltered]);

    // 当前事件无 projectId 时，带 projectId 的规则不命中，空配置仍命中。
    const missing = await service.dispatchEvent(
      String(ALICE.id),
      "approval_pending",
      { approvalKey: "appr-1" },
    );
    expect(missing.matched).toBe(1);
    expect(missing.runs.map((r) => r.automationId)).toEqual([unfiltered]);
  });

  it("dispatchEvent · matchesTriggerConfig：mention 按 keyword 子串过滤，空配置全匹配", async () => {
    const matching = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const unfiltered = "33333333-3333-4333-8333-333333333333";
    const { service } = makeService({
      automations: [
        seedAutomation({
          id: matching,
          triggerType: "mention",
          triggerConfig: { keyword: "发布" } as PersonalAutomationTriggerConfig,
        }),
        seedAutomation({
          id: other,
          triggerType: "mention",
          triggerConfig: { keyword: "故障" } as PersonalAutomationTriggerConfig,
        }),
        seedAutomation({
          id: unfiltered,
          triggerType: "mention",
          triggerConfig: {} as PersonalAutomationTriggerConfig,
        }),
      ],
    });

    const hit = await service.dispatchEvent(String(ALICE.id), "mention", {
      keyword: "今晚发布窗口",
    });
    expect(hit.matched).toBe(2);
    expect(hit.runs.map((r) => r.automationId)).toEqual([matching, unfiltered]);

    // mention 默认 1 秒冷却；注入时钟越过窗口后再验证关键词过滤分支。
    service.setCooldownNow(() => Date.now() + 2000);
    const noKeyword = await service.dispatchEvent(String(ALICE.id), "mention", {
      source: "kb.comment.mentioned",
    });
    expect(noKeyword.matched).toBe(1);
    expect(noKeyword.runs.map((r) => r.automationId)).toEqual([unfiltered]);
  });

  it("运行记录分页 / 状态过滤 / 本人隔离", async () => {
    const t1 = new Date("2026-12-20T10:00:00Z");
    const t2 = new Date("2026-12-21T10:00:00Z");
    const t3 = new Date("2026-12-22T10:00:00Z");
    const t4 = new Date("2026-12-23T10:00:00Z");
    const run1 = seedRun({
      id: "r-1",
      automationId: AUTO_ID,
      status: "ok",
      createdAt: t1,
    });
    const run2 = seedRun({
      id: "r-2",
      automationId: AUTO_ID,
      status: "failed",
      detail: "notify failed",
      createdAt: t2,
    });
    const run3 = seedRun({
      id: "r-3",
      automationId: OTHER_ID,
      status: "ok",
      createdAt: t3,
    });
    const bobRun = seedRun({
      id: "r-4",
      automationId: AUTO_ID,
      ownerUserId: String(BOB.id),
      status: "ok",
      createdAt: t4,
    });
    const { service } = makeService({
      automations: [
        seedAutomation(),
        seedAutomation({ id: OTHER_ID, name: "另一条" }),
      ],
      runs: [run1, run2, run3, bobRun],
    });

    const page1 = await service.listRuns(
      ALICE,
      runsQuery({ page: 1, pageSize: 2 }),
    );
    expect(page1.total).toBe(3);
    expect(page1.items.map((item) => item.id)).toEqual(["r-3", "r-2"]);
    expect(page1.totalPages).toBe(2);

    const okOnly = await service.listRuns(ALICE, runsQuery({ status: "ok" }));
    expect(okOnly.items.map((item) => item.id)).toEqual(["r-3", "r-1"]);

    const bobRuns = await service.listRuns(BOB, runsQuery());
    expect(bobRuns.items.map((item) => item.id)).toEqual(["r-4"]);

    const forRule = await service.listRunsForAutomation(
      ALICE,
      AUTO_ID,
      runsQuery({ status: "failed" }),
    );
    expect(forRule.items.map((item) => item.id)).toEqual(["r-2"]);

    const otherRuleRuns = await service.listRunsForAutomation(
      ALICE,
      OTHER_ID,
      runsQuery(),
    );
    expect(otherRuleRuns.items.map((item) => item.id)).toEqual(["r-3"]);
  });

  it("错误码与 HTTP 状态映射齐全", () => {
    const cases: Array<[string, number]> = [
      ["PERSONAL_AUTOMATION_NOT_FOUND", 404],
      ["PERSONAL_AUTOMATION_FORBIDDEN", 403],
      ["PERSONAL_AUTOMATION_INVALID_TRIGGER", 400],
      ["PERSONAL_AUTOMATION_INVALID_ACTION", 400],
      ["PERSONAL_AUTOMATION_LIMIT_EXCEEDED", 409],
      ["PERSONAL_AUTOMATION_INVALID_STATE", 409],
    ];
    for (const [code, status] of cases) {
      const err = new PersonalAutomationsError(code);
      expect(err.errorCode).toBe(code);
      expect(err.getStatus()).toBe(status);
    }
    const limitErr = new PersonalAutomationsError(
      "PERSONAL_AUTOMATION_LIMIT_EXCEEDED",
      { limit: 50 },
    );
    expect(limitErr.message).toContain("50");
  });

  it("审计 fail-open：审计写入抛错不影响规则创建", async () => {
    const { service } = makeService({
      audit: {
        log: jest.fn(async () => {
          throw new Error("audit down");
        }),
      },
    });
    const created = await service.create(ALICE, {
      name: "审计失败仍可创建",
      triggerType: "manual",
      actionType: "record",
    });
    expect(created.id).toBeTruthy();
  });

  describe("dispatchEvent · 规则级冷却（进程内内存 Map，多副本不共享）", () => {
    const R1 = "11111111-1111-4111-8111-111111111111";
    const R2 = "22222222-2222-4222-8222-222222222222";

    function makeClock(start = 1_000_000) {
      let now = start;
      return {
        now: () => now,
        advance(ms: number) {
          now += ms;
        },
      };
    }

    it("mention 默认 1 秒冷却：窗口内重复触发只执行 1 次，且汇报 skippedByCooldown", async () => {
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            actionType: "record",
          }),
        ],
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);
      const payload = {
        source: "kb.comment.mentioned",
        commentId: "cmt-1",
        keyword: "发布",
      };

      const first = await service.dispatchEvent(
        String(ALICE.id),
        "mention",
        payload,
      );
      expect(first.matched).toBe(1);
      expect(first.runs).toHaveLength(1);
      expect(first.skippedByCooldown).toBeUndefined();
      expect(first.runs[0].payload).toEqual(payload);

      clock.advance(999);
      const second = await service.dispatchEvent(String(ALICE.id), "mention", {
        ...payload,
        commentId: "cmt-2",
      });
      expect(second.matched).toBe(1);
      expect(second.runs).toEqual([]);
      expect(second.skippedByCooldown).toBe(1);
      expect(runsRepo.rows).toHaveLength(1);
      expect(runsRepo.rows[0].payload).toEqual(payload);
    });

    it("mention 超过 1 秒窗口后再次执行；boundary 恰好等于窗口即放行", async () => {
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            actionType: "record",
          }),
        ],
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);

      await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      clock.advance(999);
      await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(runsRepo.rows).toHaveLength(1);

      clock.advance(1); // 恰好 1000ms
      const third = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
        commentId: "cmt-3",
      });
      expect(third.runs).toHaveLength(1);
      expect(third.runs[0].payload.commentId).toBe("cmt-3");
      expect(runsRepo.rows).toHaveLength(2);
    });

    it("task_failed 与 approval_pending 默认 0 冷却：每次均执行并保留事件溯源字段", async () => {
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "task_failed",
            actionType: "record",
          }),
          seedAutomation({
            id: R2,
            triggerType: "approval_pending",
            actionType: "record",
          }),
        ],
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);

      for (let i = 0; i < 3; i += 1) {
        const fail = await service.dispatchEvent(
          String(ALICE.id),
          "task_failed",
          {
            source: "execution.failed",
            executionId: `exec-${i}`,
          },
        );
        expect(fail.runs).toHaveLength(1);
        expect(fail.runs[0].payload.executionId).toBe(`exec-${i}`);
        expect(fail.skippedByCooldown).toBeUndefined();

        const appr = await service.dispatchEvent(
          String(ALICE.id),
          "approval_pending",
          {
            source: "agent.approval.requested",
            approvalKey: `appr-${i}`,
          },
        );
        expect(appr.runs).toHaveLength(1);
        expect(appr.runs[0].payload.approvalKey).toBe(`appr-${i}`);
      }
      expect(runsRepo.rows).toHaveLength(6);
    });

    it("triggerConfig.cooldownMs 覆盖默认值（延长 mention / 缩短 task_failed / 0 关闭冷却）", async () => {
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            triggerConfig: { cooldownMs: 5000 },
          }),
          seedAutomation({
            id: R2,
            triggerType: "task_failed",
            triggerConfig: { cooldownMs: 2000 },
          }),
        ],
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);

      await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      await service.dispatchEvent(String(ALICE.id), "task_failed", {
        source: "execution.failed",
      });
      clock.advance(1000);
      const blocked = await service.dispatchEvent(
        String(ALICE.id),
        "task_failed",
        {
          source: "execution.failed",
        },
      );
      expect(blocked.runs).toEqual([]);
      expect(blocked.skippedByCooldown).toBe(1);

      clock.advance(4000); // 累计 5000ms
      const both = await service.dispatchEvent(
        String(ALICE.id),
        "task_failed",
        {
          source: "execution.failed",
        },
      );
      expect(both.runs).toHaveLength(1);
      expect(runsRepo.rows).toHaveLength(3);

      // cooldownMs=0 显式关闭冷却
      const disabled = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            triggerConfig: { cooldownMs: 0 },
          }),
        ],
      });
      disabled.service.setCooldownNow(clock.now);
      await disabled.service.dispatchEvent(String(ALICE.id), "mention", {
        source: "a",
      });
      await disabled.service.dispatchEvent(String(ALICE.id), "mention", {
        source: "b",
      });
      expect(disabled.runsRepo.rows).toHaveLength(2);
    });

    it("dispatchEvent · 注入 cooldownStore 时按 Redis 原子窗裁决并累加 skippedByCooldown", async () => {
      const cooldownStore = {
        tryAcquire: jest
          .fn()
          .mockResolvedValueOnce(true)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true),
      } as unknown as PersonalAutomationCooldownStore;
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            actionType: "record",
          }),
        ],
        cooldownStore,
      });

      const first = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
        commentId: "c1",
      });
      expect(first.runs).toHaveLength(1);
      expect(first.skippedByCooldown).toBeUndefined();
      expect(cooldownStore.tryAcquire).toHaveBeenNthCalledWith(
        1,
        String(ALICE.id),
        R1,
        1000,
      );

      const second = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
        commentId: "c2",
      });
      expect(second.runs).toEqual([]);
      expect(second.skippedByCooldown).toBe(1);
      expect(runsRepo.rows).toHaveLength(1);

      const third = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
        commentId: "c3",
      });
      expect(third.runs).toHaveLength(1);
      expect(third.skippedByCooldown).toBeUndefined();
      expect(runsRepo.rows).toHaveLength(2);
    });

    it("dispatchEvent · cooldownStore 在场时不触碰进程内内存 Map；fail-open 时主链照常执行", async () => {
      const cooldownStore = {
        tryAcquire: jest.fn().mockResolvedValue(true), // Redis 失败 fail-open
      } as unknown as PersonalAutomationCooldownStore;
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            actionType: "record",
          }),
        ],
        cooldownStore,
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);
      const cooldownMap = (
        service as unknown as { cooldownUntilByRule: Map<string, number> }
      ).cooldownUntilByRule;

      for (let i = 0; i < 3; i += 1) {
        const result = await service.dispatchEvent(
          String(ALICE.id),
          "mention",
          {
            source: "kb.comment.mentioned",
            commentId: `c${i}`,
          },
        );
        expect(result.runs).toHaveLength(1);
        expect(result.skippedByCooldown).toBeUndefined();
      }
      expect(runsRepo.rows).toHaveLength(3);
      expect(cooldownMap.size).toBe(0);
    });

    it("不同 owner 与不同 rule 的冷却互不影响", async () => {
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            actionType: "record",
          }),
          seedAutomation({
            id: R2,
            triggerType: "mention",
            actionType: "record",
          }),
          seedAutomation({
            id: R1,
            ownerUserId: String(BOB.id),
            triggerType: "mention",
            actionType: "record",
          }),
        ],
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);

      const first = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(first.runs.map((r) => r.automationId)).toEqual([R1, R2]);

      const bob = await service.dispatchEvent(String(BOB.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(bob.runs.map((r) => r.automationId)).toEqual([R1]);
      expect(bob.skippedByCooldown).toBeUndefined();

      const aliceRepeat = await service.dispatchEvent(
        String(ALICE.id),
        "mention",
        {
          source: "kb.comment.mentioned",
        },
      );
      expect(aliceRepeat.runs).toEqual([]);
      expect(aliceRepeat.skippedByCooldown).toBe(2);
      expect(runsRepo.rows).toHaveLength(3);
    });

    it("手动 run 不受冷却影响，且不给同规则写入事件冷却态", async () => {
      const { service, runsRepo } = makeService({
        automations: [
          seedAutomation({
            id: R1,
            triggerType: "mention",
            actionType: "record",
          }),
        ],
      });
      const clock = makeClock();
      service.setCooldownNow(clock.now);

      await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      await service.run(ALICE, R1);
      await service.run(ALICE, R1);
      expect(runsRepo.rows).toHaveLength(3);

      // 手动执行没有写入冷却态，首次事件仍被窗口挡住，窗口结束后正常执行。
      const blocked = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(blocked.runs).toEqual([]);
      clock.advance(1000);
      const after = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(after.runs).toHaveLength(1);
      expect(runsRepo.rows).toHaveLength(4);
    });

    it("冷却 Map 达上限（10000 键）时淘汰最旧键，不抛错且新键正常生效", async () => {
      const { service, runsRepo } = makeService();
      const clock = makeClock();
      service.setCooldownNow(clock.now);
      const cooldownMap = (
        service as unknown as {
          cooldownUntilByRule: Map<string, number>;
        }
      ).cooldownUntilByRule;

      for (let i = 0; i < PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX; i += 1) {
        cooldownMap.set(`seed-${i}`, clock.now() + 60_000);
      }
      expect(cooldownMap.size).toBe(PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX);

      await expect(
        service.dispatchEvent(String(ALICE.id), "mention", {
          source: "kb.comment.mentioned",
        }),
      ).resolves.toEqual({ matched: 0, runs: [] });

      expect(runsRepo.rows).toHaveLength(0);

      const rule = seedAutomation({
        id: R1,
        triggerType: "mention",
        actionType: "record",
        triggerConfig: { cooldownMs: 5000 },
      });
      (
        service as unknown as { automations: { find: jest.Mock } }
      ).automations.find = jest.fn(async () => [rule]);
      const first = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(first.runs).toHaveLength(1);
      expect(cooldownMap.size).toBe(PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX);
      expect(cooldownMap.has("seed-0")).toBe(false);
      const second = await service.dispatchEvent(String(ALICE.id), "mention", {
        source: "kb.comment.mentioned",
      });
      expect(second.runs).toEqual([]);
      expect(second.skippedByCooldown).toBe(1);
      expect(cooldownMap.size).toBe(PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX);
    });

    it("create / update 校验 cooldownMs 为 0–300000 的整数", async () => {
      const { service, automationsRepo } = makeService({
        automations: [seedAutomation()],
      });

      const created = await service.create(ALICE, {
        name: "自定义冷却",
        triggerType: "mention",
        triggerConfig: { cooldownMs: 2500 },
        actionType: "record",
      });
      expect(created.triggerConfig.cooldownMs).toBe(2500);
      expect(
        automationsRepo.rows[automationsRepo.rows.length - 1].triggerConfig
          .cooldownMs,
      ).toBe(2500);

      for (const bad of [-1, 300_001, 1.5, "1000"]) {
        await expectAppError(
          service.update(ALICE, AUTO_ID, {
            triggerConfig: { cooldownMs: bad as unknown as number },
          }),
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
          400,
        );
      }
    });
  });

  describe("W15-4 notify 脱敏与审计", () => {
    it("title 含凭据：通知载荷已脱敏，审计只记路径与计数", async () => {
      const notifications = {
        create: jest.fn(async () => ({ id: "notif-1" })),
      };
      const { service, audit } = makeService({
        automations: [
          seedAutomation({
            actionType: "notify",
            actionConfig: {
              title: "DB_PASSWORD=Sup3rSecret123 告警",
              body: "告警正文",
            },
          }),
        ],
        notifications,
      });

      const run = await service.run(ALICE, AUTO_ID);
      expect(run.status).toBe("ok");
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ALICE.id,
          kind: "personal_automation.notify",
          summary: "DB_PASSWORD=[REDACTED] 告警",
          payload: expect.objectContaining({
            title: "DB_PASSWORD=[REDACTED] 告警",
            body: "告警正文",
          }),
        }),
      );
      expect(audit.log).toHaveBeenCalledWith({
        action: "personal_automation.payload_redacted",
        resource: "personal_automation",
        resourceId: AUTO_ID,
        detail: {
          automationId: AUTO_ID,
          triggerType: "task_failed",
          redactedFields: ["title"],
          matchCount: 1,
        },
      });
      const auditCalls = audit.log.mock.calls as unknown as Array<
        [Record<string, unknown>]
      >;
      const redactionAudit = auditCalls
        .map(([entry]) => entry)
        .find(
          (entry) => entry.action === "personal_automation.payload_redacted",
        );
      expect(JSON.stringify(redactionAudit)).not.toContain("Sup3rSecret123");
    });

    it("body 含 Bearer：通知载荷已脱敏并写审计", async () => {
      const notifications = {
        create: jest.fn(async () => ({ id: "notif-1" })),
      };
      const { service, audit } = makeService({
        automations: [
          seedAutomation({
            actionType: "notify",
            actionConfig: {
              title: "告警标题",
              body: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
            },
          }),
        ],
        notifications,
      });

      const run = await service.run(ALICE, AUTO_ID);
      expect(run.status).toBe("ok");
      const payload = firstNotifyPayload(notifications.create);
      expect(payload.body).toBe("Authorization: [REDACTED] [REDACTED]");
      expect(JSON.stringify(payload)).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "personal_automation.payload_redacted",
          detail: {
            automationId: AUTO_ID,
            triggerType: "task_failed",
            redactedFields: ["body"],
            matchCount: 2,
          },
        }),
      );
    });

    it("事件嵌套凭据：通知 event 已脱敏并写审计", async () => {
      const notifications = {
        create: jest.fn(async () => ({ id: "notif-1" })),
      };
      const { service, audit } = makeService({
        automations: [
          seedAutomation({
            actionType: "notify",
            actionConfig: { title: "任务失败提醒", body: "请查看事件" },
          }),
        ],
        notifications,
      });

      const result = await service.dispatchEvent(
        String(ALICE.id),
        "task_failed",
        {
          taskId: "task-1",
          payload: {
            error: "apiKey=sk-live-abc123",
            dsn: "postgres://app:secret@db:5432/x",
          },
        },
      );
      expect(result.runs[0].status).toBe("ok");
      const payload = firstNotifyPayload(notifications.create);
      expect(payload.event).toEqual({
        taskId: "task-1",
        payload: {
          dsn: "postgres://app:[REDACTED]@db:5432/x",
          error: "apiKey=[REDACTED]",
        },
      });
      expect(JSON.stringify(payload)).not.toContain("sk-live-abc123");
      expect(JSON.stringify(payload)).not.toContain("app:secret@");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "personal_automation.payload_redacted",
          resource: "personal_automation",
          resourceId: AUTO_ID,
          detail: {
            automationId: AUTO_ID,
            triggerType: "task_failed",
            redactedFields: ["event.payload.dsn", "event.payload.error"],
            matchCount: 2,
          },
        }),
      );
    });

    it("无可脱敏内容：不写 payload_redacted 审计", async () => {
      const notifications = {
        create: jest.fn(async () => ({ id: "notif-1" })),
      };
      const { service, audit } = makeService({
        automations: [
          seedAutomation({
            actionType: "notify",
            actionConfig: {
              title: "任务失败提醒",
              body: "任务 nightly-etl 已失败",
            },
          }),
        ],
        notifications,
      });

      const run = await service.run(ALICE, AUTO_ID);
      expect(run.status).toBe("ok");
      expect(audit.log).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "personal_automation.run" }),
      );
      expect(audit.log).not.toHaveBeenCalledWith(
        expect.objectContaining({
          action: "personal_automation.payload_redacted",
        }),
      );
    });

    it("脱敏审计抛错 fail-open：通知仍成功且载荷已脱敏", async () => {
      const notifications = {
        create: jest.fn(async () => ({ id: "notif-1" })),
      };
      const { service } = makeService({
        automations: [
          seedAutomation({
            actionType: "notify",
            actionConfig: { title: "token=abc123", body: "告警正文" },
          }),
        ],
        notifications,
        audit: {
          log: jest.fn(async () => {
            throw new Error("audit down");
          }),
        },
      });

      const run = await service.run(ALICE, AUTO_ID);
      expect(run.status).toBe("ok");
      expect(run.detail).toBe("notified");
      expect(notifications.create).toHaveBeenCalledTimes(1);
      const payload = firstNotifyPayload(notifications.create);
      expect(payload.title).toBe("token=[REDACTED]");
      expect(JSON.stringify(payload)).not.toContain("abc123");
    });

    it("audit 服务缺席：仍成功通知并脱敏", async () => {
      const notifications = {
        create: jest.fn(async () => ({ id: "notif-1" })),
      };
      const { service } = makeService({
        automations: [
          seedAutomation({
            actionType: "notify",
            actionConfig: {
              title: "DB_PASSWORD=Sup3rSecret123",
              body: "告警正文",
            },
          }),
        ],
        notifications,
        audit: null,
      });

      const run = await service.run(ALICE, AUTO_ID);
      expect(run.status).toBe("ok");
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            title: "DB_PASSWORD=[REDACTED]",
          }),
        }),
      );
    });
  });
});

/**
 * Wave 42 Slice AUTO-1：run_employee / run_task 动作、入站 Webhook 触发与令牌轮换。
 */
describe("PersonalAutomationsService Wave 42 AUTO-1", () => {
  const WEBHOOK_HASH = createHash("sha256")
    .update("paw_test_token")
    .digest("hex");

  it("创建 run_employee 规则：缺 employeeId / promptTemplate 400，齐全通过", async () => {
    const { service } = makeService();
    await expectAppError(
      service.create(ALICE, {
        name: "员工规则",
        triggerType: "schedule",
        triggerConfig: { cron: "0 9 * * 1-5" },
        actionType: "run_employee",
        actionConfig: { promptTemplate: "汇总失败任务" },
      } as never),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "员工规则",
        triggerType: "schedule",
        triggerConfig: { cron: "0 9 * * 1-5" },
        actionType: "run_employee",
        actionConfig: { employeeId: "emp-1" },
      } as never),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );
    await expectAppError(
      service.create(ALICE, {
        name: "员工规则",
        triggerType: "schedule",
        triggerConfig: { cron: "0 9 * * 1-5" },
        actionType: "run_employee",
        actionConfig: {
          employeeId: "emp-1",
          promptTemplate: "汇总失败任务",
          notifySummary: "yes",
        },
      } as never),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );

    const view = await service.create(ALICE, {
      name: "员工规则",
      triggerType: "schedule",
      triggerConfig: { cron: "0 9 * * 1-5" },
      actionType: "run_employee",
      actionConfig: {
        employeeId: "emp-1",
        promptTemplate: "请汇总 {{event.title}}",
        notifySummary: true,
      },
    } as never);
    expect(view.actionType).toBe("run_employee");
    expect(view.actionConfig).toMatchObject({
      employeeId: "emp-1",
      promptTemplate: "请汇总 {{event.title}}",
      notifySummary: true,
    });
  });

  it("创建 run_task 规则：缺 taskId 400，带 taskId 通过；webhook 触发类型允许创建", async () => {
    const { service } = makeService();
    await expectAppError(
      service.create(ALICE, {
        name: "任务规则",
        triggerType: "schedule",
        triggerConfig: { cron: "0 3 * * *" },
        actionType: "run_task",
        actionConfig: {},
      } as never),
      "PERSONAL_AUTOMATION_INVALID_ACTION",
      400,
    );

    const taskRule = await service.create(ALICE, {
      name: "任务规则",
      triggerType: "schedule",
      triggerConfig: { cron: "0 3 * * *" },
      actionType: "run_task",
      actionConfig: { taskId: "task-1" },
    } as never);
    expect(taskRule.actionConfig).toEqual({ taskId: "task-1" });

    const webhookRule = await service.create(ALICE, {
      name: "入站告警",
      triggerType: "webhook",
      triggerConfig: { cooldownMs: 5000 },
      actionType: "record",
    } as never);
    expect(webhookRule.triggerType).toBe("webhook");
    expect(webhookRule.hasWebhookToken).toBe(false);
    expect(webhookRule.webhookTokenPrefix).toBeNull();
  });

  it("rotateWebhookToken：明文只返回一次，库内只存 sha256 哈希与前缀，旧令牌随即失效", async () => {
    const { service, automationsRepo } = makeService({
      automations: [
        seedAutomation({
          triggerType: "webhook",
          triggerConfig: {},
          actionType: "record",
        }),
      ],
    });
    const first = await service.rotateWebhookToken(ALICE, AUTO_ID);
    expect(first.webhookToken).toMatch(/^paw_[A-Za-z0-9_-]{40,}$/);
    expect(first.webhookTokenPrefix).toBe(first.webhookToken.slice(0, 12));
    expect(first.automation.hasWebhookToken).toBe(true);
    expect(first.automation.webhookTokenPrefix).toBe(first.webhookTokenPrefix);
    expect(first.webhookPath).toBe(
      `/api/personal-automations/webhooks/${AUTO_ID}`,
    );
    const stored = automationsRepo.rows[0];
    expect(stored.webhookTokenHash).toBe(
      createHash("sha256").update(first.webhookToken).digest("hex"),
    );
    expect(stored.webhookTokenHash).not.toBe(first.webhookToken);
    expect(JSON.stringify(first.automation)).not.toContain(first.webhookToken);

    const second = await service.rotateWebhookToken(ALICE, AUTO_ID);
    expect(second.webhookToken).not.toBe(first.webhookToken);
    expect(automationsRepo.rows[0].webhookTokenHash).toBe(
      createHash("sha256").update(second.webhookToken).digest("hex"),
    );
    // 旧令牌立即失效
    await expect(
      service.triggerWebhook(AUTO_ID, first.webhookToken, { title: "x" }),
    ).rejects.toMatchObject({
      errorCode: "PERSONAL_AUTOMATION_WEBHOOK_UNAUTHORIZED",
    });
  });

  it("run_employee 手动执行：调 actionRunner 并把 sessionId 落到 run 记录，列表可见", async () => {
    const actionRunner = {
      execute: jest.fn(async () => ({
        status: "ok",
        detail: "employee session started: sess-1",
        sessionId: "sess-1",
      })),
    } as unknown as PersonalAutomationActionRunnerService;
    const { service } = makeService({
      automations: [
        seedAutomation({
          actionType: "run_employee",
          actionConfig: {
            employeeId: "emp-1",
            promptTemplate: "汇总 {{event.title}}",
          },
        }),
        seedAutomation({
          id: OTHER_ID,
          actionType: "run_task",
          actionConfig: { taskId: "task-1" },
        }),
      ],
      actionRunner,
    });

    const run = await service.run(ALICE, AUTO_ID);
    expect(run.status).toBe("ok");
    expect(run.detail).toBe("employee session started: sess-1");
    expect(run.sessionId).toBe("sess-1");
    expect(actionRunner.execute).toHaveBeenCalledTimes(1);
    const [calledRule, calledPayload] = (actionRunner.execute as jest.Mock).mock
      .calls[0] as [PersonalAutomation, Record<string, unknown>];
    expect(calledRule.id).toBe(AUTO_ID);
    expect(calledPayload).toMatchObject({ source: "manual" });

    const runs = await service.listRuns(ALICE, {
      page: 1,
      pageSize: 10,
    } as never);
    expect(runs.items[0].sessionId).toBe("sess-1");
  });

  it("run_employee 执行器缺席或返回失败：落 failed run 且 sessionId 为空", async () => {
    const noRunner = makeService({
      automations: [
        seedAutomation({
          actionType: "run_employee",
          actionConfig: { employeeId: "emp-1", promptTemplate: "x" },
        }),
      ],
      actionRunner: null,
    });
    const runA = await noRunner.service.run(ALICE, AUTO_ID);
    expect(runA.status).toBe("failed");
    expect(runA.detail).toBe("action runner unavailable");
    expect(runA.sessionId).toBeNull();

    const failingRunner = {
      execute: jest.fn(async () => ({
        status: "failed",
        detail: "employee grant missing or expired",
        sessionId: null,
      })),
    } as unknown as PersonalAutomationActionRunnerService;
    const withRunner = makeService({
      automations: [
        seedAutomation({
          actionType: "run_employee",
          actionConfig: { employeeId: "emp-1", promptTemplate: "x" },
        }),
      ],
      actionRunner: failingRunner,
    });
    const runB = await withRunner.service.run(ALICE, AUTO_ID);
    expect(runB.status).toBe("failed");
    expect(runB.detail).toBe("employee grant missing or expired");
    expect(runB.sessionId).toBeNull();
  });

  it("dispatchEvent 不吃 webhook 触发，避免绕过规则级令牌鉴权", async () => {
    const { service } = makeService({
      automations: [
        seedAutomation({
          triggerType: "webhook",
          triggerConfig: {},
          actionType: "record",
          webhookTokenHash: WEBHOOK_HASH,
          webhookTokenPrefix: "paw_test_tok",
        }),
      ],
    });
    const result = await service.dispatchEvent(String(ALICE.id), "webhook", {
      title: "bypass",
    });
    expect(result).toEqual({ matched: 0, runs: [] });
  });

  it("triggerWebhook：错误令牌 / 非 webhook / 停用 / 未生成令牌 一律 401 不泄露存在性", async () => {
    const active = seedAutomation({
      triggerType: "webhook",
      triggerConfig: {},
      actionType: "record",
      webhookTokenHash: WEBHOOK_HASH,
      webhookTokenPrefix: "paw_test_tok",
    });
    const { service } = makeService({
      automations: [
        active,
        seedAutomation({
          id: OTHER_ID,
          triggerType: "manual",
          webhookTokenHash: WEBHOOK_HASH,
        }),
        seedAutomation({
          id: "44444444-4444-4444-8444-444444444444",
          triggerType: "webhook",
          enabled: false,
          webhookTokenHash: WEBHOOK_HASH,
        }),
        seedAutomation({
          id: "55555555-5555-4555-8555-555555555555",
          triggerType: "webhook",
          webhookTokenHash: null,
        }),
        seedAutomation({
          id: "66666666-6666-4666-8666-666666666666",
          triggerType: "manual",
          webhookTokenHash: WEBHOOK_HASH,
        }),
      ],
    });

    const cases: Array<[string, string]> = [
      [AUTO_ID, "wrong-token"],
      [AUTO_ID, ""],
      [OTHER_ID, "paw_test_token"], // triggerType 非 webhook
      ["44444444-4444-4444-8444-444444444444", "paw_test_token"], // 已停用
      ["55555555-5555-4555-8555-555555555555", "paw_test_token"], // 未生成令牌
      ["66666666-6666-4666-8666-666666666666", "paw_test_token"], // 非 webhook
      ["77777777-7777-4777-8777-777777777777", "paw_test_token"], // 不存在
    ];
    for (const [id, token] of cases) {
      await expect(
        service.triggerWebhook(id, token, { title: "x" }),
      ).rejects.toMatchObject({
        errorCode: "PERSONAL_AUTOMATION_WEBHOOK_UNAUTHORIZED",
        status: 401,
      });
    }
  });

  it("triggerWebhook：正确令牌触发执行并注入 source/receivedAt；冷却窗内重复请求被合并", async () => {
    const cooldownStore = {
      tryAcquire: jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false),
    };
    const { service, runsRepo } = makeService({
      automations: [
        seedAutomation({
          triggerType: "webhook",
          triggerConfig: { cooldownMs: 60000 },
          actionType: "record",
          webhookTokenHash: WEBHOOK_HASH,
          webhookTokenPrefix: "paw_test_tok",
        }),
      ],
      cooldownStore: cooldownStore as never,
    });

    const first = await service.triggerWebhook(AUTO_ID, "paw_test_token", {
      title: "Alert",
      summary: "CPU high",
    });
    expect(first.matched).toBe(1);
    expect(first.runs).toHaveLength(1);
    expect(first.runs[0].status).toBe("ok");
    expect(first.runs[0].triggerType).toBe("webhook");
    expect(first.runs[0].payload).toMatchObject({
      title: "Alert",
      summary: "CPU high",
      source: "webhook",
    });
    expect(typeof first.runs[0].payload.receivedAt).toBe("string");
    expect(cooldownStore.tryAcquire).toHaveBeenCalledWith(
      String(ALICE.id),
      AUTO_ID,
      60000,
    );
    expect(runsRepo.rows).toHaveLength(1);

    const second = await service.triggerWebhook(AUTO_ID, "paw_test_token", {
      title: "Alert 2",
    });
    expect(second.matched).toBe(1);
    expect(second.runs).toEqual([]);
    expect(second.skippedByCooldown).toBe(1);
    expect(runsRepo.rows).toHaveLength(1);
  });

  it("triggerWebhook：同样经过回环防护，被拦截时返回 skippedByLoopGuard", async () => {
    const loopGuard = {
      getConfig: jest.fn(async () => ({
        windowMs: 60000,
        maxTurns: 2,
        cooldownMs: 1000,
      })),
      checkAndHit: jest.fn(async () => ({ allowed: false })),
    };
    const actionRunner = {
      execute: jest.fn(),
    } as unknown as PersonalAutomationActionRunnerService;
    const { service, runsRepo } = makeService({
      automations: [
        seedAutomation({
          triggerType: "webhook",
          triggerConfig: {},
          actionType: "record",
          webhookTokenHash: WEBHOOK_HASH,
        }),
      ],
      loopGuard: loopGuard as unknown as LoopGuardService,
      actionRunner,
    });

    const result = await service.triggerWebhook(AUTO_ID, "paw_test_token", {
      title: "loop",
    });
    expect(result.matched).toBe(1);
    expect(result.runs).toEqual([]);
    expect(result.skippedByLoopGuard).toBe(1);
    expect(loopGuard.checkAndHit).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "automation" }),
    );
    expect(runsRepo.rows).toHaveLength(0);
  });
});
