import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { PersonalAutomationsService } from "../personal-automations.service";
import { PersonalAutomationScheduleService } from "../personal-automation-schedule.service";
import {
  EMPLOYEE_SESSION_DELIVERY_ACTOR,
  MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES,
  PersonalAutomationEmployeeSessionService,
} from "../personal-automation-employee-session.service";
import { PersonalAutomationScheduleError } from "../personal-automation-schedule.errors";
import { PersonalAutomationsError } from "../personal-automations.errors";
import {
  PersonalAutomation,
  type PersonalAutomationTriggerConfig,
} from "../entities/personal-automation.entity";
import { PersonalAutomationSchedule } from "../entities/personal-automation-schedule.entity";
import { AgentEventStreamService } from "../../agent/runtime/agent-event-stream.service";
import { AuditService } from "../../audit/audit.service";

/**
 * Wave 59：员工会话定时回流（R16 净室借鉴）单测 —— 内存替身，未接真 PG / Redis。
 *
 * 覆盖：
 *  (1) 创建即预排下一次 run + 冻结触发快照 + 审计；
 *  (2) 归属越权：创建/列表/取消跨会话或跨用户一律与不存在同形 404；
 *  (3) 每会话活跃上限 50、无下一次落点 cron 拒绝；
 *  (4) 到期回流原会话：复用原投递信封、不新建会话、不调用 dispatchEvent；
 *  (5) 漏送 / 失败码摘要：failed(agent_gone 归档/删除)、previous_running、
 *      deadline_exceeded、终态拒绝与通道异常；
 *  (6) 旧语义兼容：employeeSessionId=null 仍走 dispatchEvent；
 *  (7) 人主动停用 / 取消不产生告警摘要（无 run、无 failed）。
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
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AUTO_ID = "11111111-1111-4111-8111-111111111111";
const AUTO_2 = "22222222-2222-4222-8222-222222222222";
const SCHEDULE_ID = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PROJECT_ID = "pppppppp-pppp-4ppp-8ppp-pppppppppppp";
const baseDate = new Date("2026-12-29T10:00:00Z");

function matches(
  where: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean {
  return Object.entries(where ?? {}).every(([key, value]) => {
    if (value === undefined) return true;
    if (
      value &&
      typeof value === "object" &&
      Array.isArray((value as { value?: unknown }).value)
    ) {
      return (value as { value: unknown[] }).value.includes(row[key]);
    }
    return row[key] === value;
  });
}

function seedSession(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    kind: "employee_chat",
    status: "succeeded",
    createdBy: `user:${ALICE.id}`,
    assignedToUserId: null as number | null,
    contextJson: { employeeId: EMPLOYEE_ID, projectId: PROJECT_ID },
    ...overrides,
  };
}

function seedAutomation(
  overrides: Partial<PersonalAutomation> = {},
): PersonalAutomation {
  return {
    id: AUTO_ID,
    name: "每日巡检",
    description: null,
    ownerUserId: String(ALICE.id),
    employeeSessionId: SESSION_ID,
    triggerType: "schedule",
    triggerConfig: {
      cron: "*/5 * * * *",
      prompt: "巡检一下昨天的告警",
      employeeScheduleSnapshot: {
        sessionId: SESSION_ID,
        sessionKind: "employee_chat",
        employeeId: EMPLOYEE_ID,
        projectId: PROJECT_ID,
        capturedAt: baseDate.toISOString(),
      },
    } as PersonalAutomationTriggerConfig,
    actionType: "record",
    actionConfig: {},
    webhookTokenHash: null,
    webhookTokenPrefix: null,
    enabled: true,
    lastRunAt: null,
    runCount: 0,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedSchedule(
  overrides: Partial<PersonalAutomationSchedule> = {},
): PersonalAutomationSchedule {
  return {
    id: SCHEDULE_ID,
    automationId: AUTO_ID,
    ownerUserId: String(ALICE.id),
    cron: "*/5 * * * *",
    enabled: true,
    nextRunAt: baseDate,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeHarness(
  opts: {
    automations?: PersonalAutomation[];
    schedules?: PersonalAutomationSchedule[];
    sessions?: ReturnType<typeof seedSession>[];
    archived?: string[];
    stream?: Record<string, jest.Mock>;
    audit?: { log: jest.Mock };
  } = {},
) {
  const automationRows = (opts.automations ?? []).map((row) => ({
    ...row,
    triggerConfig: { ...row.triggerConfig },
  }));
  const scheduleRows = (opts.schedules ?? []).map((row) => ({ ...row }));
  const sessionRows = (opts.sessions ?? [seedSession()]).map((row) => ({
    ...row,
  }));
  const runRows: Record<string, unknown>[] = [];
  const archived = new Set(opts.archived ?? []);
  const stream = opts.stream ?? {
    sendMessageAndResume: jest.fn(async () => ({
      sessionId: SESSION_ID,
      status: "pending",
      stepSeq: 1,
      action: "enqueued",
    })),
  };
  const audit = opts.audit ?? { log: jest.fn(async () => undefined) };

  const automations: any = {
    rows: automationRows,
    insert: jest.fn(async (row: PersonalAutomation) => {
      automationRows.push({ ...row });
    }),
    count: jest.fn(
      async ({ where }: any = {}) =>
        automationRows.filter((row) => matches(where ?? {}, row)).length,
    ),
    find: jest.fn(async ({ where, order }: any = {}) => {
      const found = automationRows.filter((row) => matches(where ?? {}, row));
      if (order?.createdAt === "DESC") {
        found.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        );
      }
      return found.map((row) => ({ ...row }));
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const row = automationRows.find((item) => matches(where, item));
      return row ? { ...row } : null;
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of automationRows) {
        if (!matches(where, row)) continue;
        for (const [key, value] of Object.entries(patch)) {
          if (typeof value === "function") {
            row[key] = Number(row[key] ?? 0) + 1;
          } else {
            row[key] = value;
          }
        }
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (where: any) => {
      let affected = 0;
      for (let i = automationRows.length - 1; i >= 0; i -= 1) {
        if (matches(where, automationRows[i])) {
          automationRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };

  const schedules: any = {
    rows: scheduleRows,
    create: jest.fn((row: PersonalAutomationSchedule) => ({ ...row })),
    upsert: jest.fn(async (row: PersonalAutomationSchedule) => {
      const idx = scheduleRows.findIndex(
        (item) => item.automationId === row.automationId,
      );
      if (idx >= 0) scheduleRows[idx] = { ...scheduleRows[idx], ...row };
      else scheduleRows.push({ ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    find: jest.fn(async ({ where }: any = {}) =>
      scheduleRows
        .filter((row) => matches(where ?? {}, row))
        .map((row) => ({ ...row })),
    ),
    findOne: jest.fn(async ({ where }: any) => {
      const row = scheduleRows.find((item) => matches(where, item));
      return row ? { ...row } : null;
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of scheduleRows) {
        if (!matches(where, row)) continue;
        Object.assign(row, patch);
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (where: any) => {
      let affected = 0;
      for (let i = scheduleRows.length - 1; i >= 0; i -= 1) {
        if (matches(where, scheduleRows[i])) {
          scheduleRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes("FOR UPDATE SKIP LOCKED")) {
        const [nowArg, limitArg] = params;
        const now = nowArg instanceof Date ? nowArg : new Date();
        const due = scheduleRows
          .filter(
            (row) => row.enabled && row.nextRunAt.getTime() <= now.getTime(),
          )
          .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime())
          .slice(0, limitArg ?? 50);
        const returned = due.map((row) => ({
          ...row,
          dueAt: row.nextRunAt,
        }));
        for (const row of due) row.nextRunAt = now;
        return [returned, returned.length];
      }
      return [[], 0];
    }),
  };

  const runs: any = {
    rows: runRows,
    insert: jest.fn(async (row: Record<string, unknown>) => {
      runRows.push({ ...row });
    }),
    delete: jest.fn(async (where: any) => {
      let affected = 0;
      for (let i = runRows.length - 1; i >= 0; i -= 1) {
        if (matches(where, runRows[i])) {
          runRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };

  const sessions: any = {
    rows: sessionRows,
    findOne: jest.fn(async ({ where }: any) => {
      const row = sessionRows.find((item) => matches(where, item));
      return row ? { ...row } : null;
    }),
    query: jest.fn(async (_sql: string, params: any[] = []) =>
      archived.has(params[0]) ? [{ hit: 1 }] : [],
    ),
    create: jest.fn(),
    insert: jest.fn(),
  };

  const moduleRef = {
    get: jest.fn((token: unknown) => {
      if (token === AgentEventStreamService) return stream;
      if (token === AuditService) return audit;
      return null;
    }),
  };

  const service = new PersonalAutomationEmployeeSessionService(
    automations as never,
    schedules as never,
    runs as never,
    sessions as never,
    moduleRef as never,
  );
  const dispatchEvent = jest.fn(async () => ({ matched: 1, runs: [] }));
  const personalAutomations = {
    dispatchEvent,
  } as unknown as PersonalAutomationsService;
  const scheduleService = new PersonalAutomationScheduleService(
    schedules as never,
    automations as never,
    personalAutomations,
    null,
    service,
  );
  return {
    service,
    scheduleService,
    automations,
    schedules,
    runs,
    sessions,
    stream,
    audit,
    dispatchEvent,
    moduleRef,
    archived,
  };
}

async function expectHttpError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as
    | PersonalAutomationScheduleError
    | PersonalAutomationsError
    | { errorCode?: string; getStatus?: () => number }
    | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(typeof err?.getStatus === "function" ? err.getStatus() : -1).toBe(
    status,
  );
}

describe("PersonalAutomationEmployeeSessionService · 创建 / 列表 / 取消", () => {
  it("创建：绑定 caller 会话、预排下一次 run、冻结触发快照并写审计", async () => {
    const h = makeHarness();
    const view = await h.service.createForSession(
      { sessionId: SESSION_ID, user: ALICE },
      {
        sessionId: SESSION_ID,
        prompt: "  巡检一下昨天的告警  ",
        cron: "*/5 * * * *",
      },
      baseDate,
    );
    expect(view).toMatchObject({
      sessionId: SESSION_ID,
      ownerUserId: String(ALICE.id),
      prompt: "巡检一下昨天的告警",
      cron: "*/5 * * * *",
      enabled: true,
      lastStatus: null,
      lastError: null,
    });
    expect(view.nextRunAt?.toISOString()).toBe("2026-12-29T10:05:00.000Z");
    expect(h.automations.rows).toHaveLength(1);
    expect(h.automations.rows[0]).toMatchObject({
      employeeSessionId: SESSION_ID,
      triggerType: "schedule",
      enabled: true,
    });
    expect(h.automations.rows[0].triggerConfig).toMatchObject({
      cron: "*/5 * * * *",
      prompt: "巡检一下昨天的告警",
      employeeScheduleSnapshot: {
        sessionId: SESSION_ID,
        sessionKind: "employee_chat",
        employeeId: EMPLOYEE_ID,
        projectId: PROJECT_ID,
        capturedAt: baseDate.toISOString(),
      },
    });
    expect(h.schedules.rows).toHaveLength(1);
    expect(h.schedules.rows[0]).toMatchObject({
      automationId: view.id,
      ownerUserId: String(ALICE.id),
      cron: "*/5 * * * *",
      enabled: true,
    });
    expect(h.schedules.rows[0].nextRunAt.toISOString()).toBe(
      "2026-12-29T10:05:00.000Z",
    );
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "personal_automation.employee_schedule.create",
        resource: "personal_automation",
        resourceId: view.id,
        userId: ALICE.id,
      }),
    );
  });

  it("创建：别人的会话 / 不存在的会话与不存在同形 404；归档会话 409", async () => {
    const h = makeHarness({
      sessions: [seedSession({ createdBy: `user:${BOB.id}` })],
    });
    await expectHttpError(
      h.service.createForSession(
        { sessionId: SESSION_ID, user: ALICE },
        { sessionId: SESSION_ID, prompt: "p", cron: "* * * * *" },
        baseDate,
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    await expectHttpError(
      h.service.createForSession(
        { sessionId: SESSION_2, user: ALICE },
        { sessionId: SESSION_2, prompt: "p", cron: "* * * * *" },
        baseDate,
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    expect(h.automations.rows).toHaveLength(0);

    const archivedHarness = makeHarness({ archived: [SESSION_ID] });
    await expectHttpError(
      archivedHarness.service.createForSession(
        { sessionId: SESSION_ID, user: ALICE },
        { sessionId: SESSION_ID, prompt: "p", cron: "* * * * *" },
        baseDate,
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_STATE",
      409,
    );
    expect(archivedHarness.automations.rows).toHaveLength(0);
  });

  it("创建：每会话活跃上限 50（停用不计数），超出 409 且零落库", async () => {
    const active = Array.from(
      { length: MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES },
      (_, i) =>
        seedAutomation({
          id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          name: `定时 ${i}`,
        }),
    );
    const full = makeHarness({ automations: active });
    await expectHttpError(
      full.service.createForSession(
        { sessionId: SESSION_ID, user: ALICE },
        { sessionId: SESSION_ID, prompt: "p", cron: "* * * * *" },
        baseDate,
      ),
      "PERSONAL_AUTOMATION_LIMIT_EXCEEDED",
      409,
    );
    expect(full.automations.rows).toHaveLength(
      MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES,
    );
    expect(full.schedules.upsert).not.toHaveBeenCalled();
    expect(full.audit.log).not.toHaveBeenCalled();

    // 49 条活跃 + 1 条停用：停用不占活跃额度，仍可创建。
    const withDisabled = makeHarness({
      automations: [
        ...active.slice(0, MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES - 1),
        seedAutomation({
          id: "00000000-0000-4000-8000-999999999999",
          enabled: false,
        }),
      ],
    });
    const created = await withDisabled.service.createForSession(
      { sessionId: SESSION_ID, user: ALICE },
      { sessionId: SESSION_ID, prompt: "p", cron: "* * * * *" },
      baseDate,
    );
    expect(created.sessionId).toBe(SESSION_ID);
  });

  it("创建：拒绝永远不会有下一次的 cron 与空 prompt，零落库", async () => {
    const h = makeHarness();
    // 语法合法（2 月 29 日且周一），但 4 年扫描窗口内无落点。
    await expectHttpError(
      h.service.createForSession(
        { sessionId: SESSION_ID, user: ALICE },
        { sessionId: SESSION_ID, prompt: "p", cron: "0 0 29 2 1" },
        baseDate,
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );
    await expectHttpError(
      h.service.createForSession(
        { sessionId: SESSION_ID, user: ALICE },
        { sessionId: SESSION_ID, prompt: "   ", cron: "* * * * *" },
        baseDate,
      ),
      "VALIDATION_FAILED",
      400,
    );
    expect(h.automations.rows).toHaveLength(0);
    expect(h.schedules.rows).toHaveLength(0);
  });

  it("列表：只返回 caller.sessionId + 当前用户的定时；越权会话 404", async () => {
    const h = makeHarness({
      automations: [
        seedAutomation({ id: AUTO_ID, name: "本会话 1" }),
        seedAutomation({
          id: AUTO_2,
          name: "本会话 2",
          createdAt: new Date("2026-12-29T09:00:00Z"),
        }),
        seedAutomation({
          id: "44444444-4444-4444-8444-444444444444",
          name: "别的会话",
          employeeSessionId: SESSION_2,
        }),
        seedAutomation({
          id: "55555555-5555-4555-8555-555555555555",
          name: "别人的",
          ownerUserId: String(BOB.id),
        }),
      ],
      schedules: [
        seedSchedule({ id: SCHEDULE_ID, automationId: AUTO_ID }),
        seedSchedule({
          id: "66666666-6666-4666-8666-666666666666",
          automationId: AUTO_2,
          cron: "0 * * * *",
          nextRunAt: new Date("2026-12-29T11:00:00Z"),
        }),
      ],
      sessions: [seedSession(), seedSession({ id: SESSION_2 })],
    });
    const page = await h.service.listForSession({
      sessionId: SESSION_ID,
      user: ALICE,
    });
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.id)).toEqual([AUTO_ID, AUTO_2]);
    expect(page.items[0]).toMatchObject({
      sessionId: SESSION_ID,
      scheduleId: SCHEDULE_ID,
      prompt: "巡检一下昨天的告警",
      cron: "*/5 * * * *",
    });
    await expectHttpError(
      h.service.listForSession({ sessionId: SESSION_ID, user: BOB }),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
  });

  it("取消：跨会话 / 跨用户 / 不存在同形 404；本人取消清理 schedule + runs", async () => {
    const h = makeHarness({
      automations: [seedAutomation()],
      schedules: [seedSchedule()],
      sessions: [seedSession(), seedSession({ id: SESSION_2 })],
    });
    await h.runs.insert({
      automationId: AUTO_ID,
      ownerUserId: String(ALICE.id),
    });

    await expectHttpError(
      h.service.cancelForSession(
        { sessionId: SESSION_2, user: ALICE },
        AUTO_ID,
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    await expectHttpError(
      h.service.cancelForSession({ sessionId: SESSION_ID, user: BOB }, AUTO_ID),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    await expectHttpError(
      h.service.cancelForSession(
        { sessionId: SESSION_ID, user: ALICE },
        "77777777-7777-4777-8777-777777777777",
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    expect(h.automations.rows).toHaveLength(1);
    expect(h.audit.log).not.toHaveBeenCalled();

    await h.service.cancelForSession(
      { sessionId: SESSION_ID, user: ALICE },
      AUTO_ID,
    );
    expect(h.automations.rows).toHaveLength(0);
    expect(h.schedules.rows).toHaveLength(0);
    expect(h.runs.rows).toHaveLength(0);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "personal_automation.employee_schedule.cancel",
        resourceId: AUTO_ID,
      }),
    );
  });
});

describe("PersonalAutomationEmployeeSessionService · 到期回流与漏送摘要", () => {
  it("回流原会话：原投递信封送回同一 sessionId，不新建会话、不 dispatchEvent", async () => {
    const h = makeHarness({
      automations: [seedAutomation()],
      schedules: [seedSchedule()],
      sessions: [seedSession({ status: "failed" })],
    });
    const count = await h.scheduleService.runDue(baseDate);
    expect(count).toBe(1);
    expect(h.dispatchEvent).not.toHaveBeenCalled();
    expect(h.sessions.create).not.toHaveBeenCalled();
    expect(h.sessions.insert).not.toHaveBeenCalled();
    expect(h.stream.sendMessageAndResume).toHaveBeenCalledTimes(1);
    const [sessionId, envelope] = h.stream.sendMessageAndResume.mock.calls[0];
    expect(sessionId).toBe(SESSION_ID);
    expect(envelope).toMatchObject({
      content: "巡检一下昨天的告警",
      mode: "followup",
      actor: EMPLOYEE_SESSION_DELIVERY_ACTOR,
      viewer: undefined,
    });
    expect(envelope.clientMessageId).toMatch(/^pa_[0-9a-f]+_\d+$/);
    expect(h.schedules.rows[0]).toMatchObject({
      lastStatus: "ok",
      lastError: null,
    });
    expect(h.schedules.rows[0].nextRunAt.toISOString()).toBe(
      "2026-12-29T10:05:00.000Z",
    );
    expect(h.runs.rows).toHaveLength(1);
    expect(h.runs.rows[0]).toMatchObject({
      automationId: AUTO_ID,
      status: "ok",
      detail: null,
      sessionId: SESSION_ID,
      payload: expect.objectContaining({
        source: "cron",
        employeeSessionId: SESSION_ID,
        deliveryAction: "enqueued",
      }),
    });
    expect(h.automations.rows[0].runCount).toBe(1);
  });

  it("旧语义兼容：employeeSessionId=null 仍走 dispatchEvent，绝不触碰会话投递", async () => {
    const h = makeHarness({
      automations: [
        seedAutomation({
          employeeSessionId: null,
          triggerConfig: { cron: "*/5 * * * *" },
        }),
      ],
      schedules: [seedSchedule()],
    });
    const count = await h.scheduleService.runDue(baseDate);
    expect(count).toBe(1);
    expect(h.dispatchEvent).toHaveBeenCalledWith(String(ALICE.id), "schedule", {
      source: "cron",
      automationId: AUTO_ID,
      cron: "*/5 * * * *",
    });
    expect(h.stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(h.runs.rows).toHaveLength(0);
    expect(h.schedules.rows[0].lastStatus).toBe("ok");
  });

  it("目标会话已归档 / 已删除：run 标失败，摘要含 failed 与 agent_gone", async () => {
    const archived = makeHarness({
      automations: [seedAutomation()],
      schedules: [seedSchedule()],
      archived: [SESSION_ID],
    });
    await archived.scheduleService.runDue(baseDate);
    expect(archived.stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(archived.schedules.rows[0].lastStatus).toBe("failed");
    expect(archived.schedules.rows[0].lastError).toMatch(
      /^failed: agent_gone.*归档/,
    );
    expect(archived.runs.rows[0]).toMatchObject({
      status: "failed",
      detail: archived.schedules.rows[0].lastError,
      payload: expect.objectContaining({ reasonCode: "failed" }),
    });

    const deleted = makeHarness({ sessions: [] });
    await deleted.service.deliverDue({
      automation: seedAutomation(),
      schedule: seedSchedule(),
      trigger: "cron",
      dueAt: baseDate,
      now: baseDate,
    });
    expect(deleted.sessions.create).not.toHaveBeenCalled();
    expect(deleted.runs.rows[0]).toMatchObject({ status: "failed" });
    expect(String(deleted.runs.rows[0].detail)).toMatch(
      /^failed: agent_gone.*删除/,
    );
  });

  it("上一轮未结束 → previous_running；超期 → deadline_exceeded；均不投递", async () => {
    const busy = makeHarness({
      sessions: [seedSession({ status: "running" })],
    });
    const busyOutcome = await busy.service.deliverDue({
      automation: seedAutomation(),
      schedule: seedSchedule(),
      trigger: "cron",
      dueAt: baseDate,
      now: baseDate,
    });
    expect(busyOutcome.status).toBe("failed");
    expect(busyOutcome.error).toMatch(/^previous_running:/);
    expect(busy.stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(busy.runs.rows[0].payload).toMatchObject({
      reasonCode: "previous_running",
    });

    const late = makeHarness();
    const lateNow = new Date(baseDate.getTime() + 10 * 60_000);
    const lateOutcome = await late.service.deliverDue({
      automation: seedAutomation(),
      schedule: seedSchedule(),
      trigger: "cron",
      dueAt: baseDate,
      now: lateNow,
    });
    expect(lateOutcome.status).toBe("failed");
    expect(lateOutcome.error).toMatch(/^deadline_exceeded:/);
    expect(late.stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(late.runs.rows[0].payload).toMatchObject({
      reasonCode: "deadline_exceeded",
    });
  });

  it("终态拒绝 / 通道异常 → failed 摘要，不抛错、不新建会话", async () => {
    const terminal = makeHarness({
      sessions: [seedSession({ status: "succeeded" })],
    });
    const terminalOutcome = await terminal.service.deliverDue({
      automation: seedAutomation(),
      schedule: seedSchedule(),
      trigger: "cron",
      dueAt: baseDate,
      now: baseDate,
    });
    expect(terminalOutcome.status).toBe("failed");
    expect(terminalOutcome.error).toMatch(/^failed: .*终态/);
    expect(terminal.stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(terminal.sessions.create).not.toHaveBeenCalled();

    const throwing = makeHarness({
      sessions: [seedSession({ status: "failed" })],
      stream: {
        sendMessageAndResume: jest.fn(async () => {
          throw new Error("stream boom");
        }),
      },
    });
    const thrownOutcome = await throwing.service.deliverDue({
      automation: seedAutomation(),
      schedule: seedSchedule(),
      trigger: "cron",
      dueAt: baseDate,
      now: baseDate,
    });
    expect(thrownOutcome.status).toBe("failed");
    expect(thrownOutcome.error).toBe("failed: stream boom");
    expect(throwing.runs.rows[0]).toMatchObject({ status: "failed" });
    expect(throwing.sessions.create).not.toHaveBeenCalled();
  });

  it("人主动停用规则：计划被清理，不产生漏送告警摘要与 run", async () => {
    const h = makeHarness({
      automations: [seedAutomation({ enabled: false })],
      schedules: [seedSchedule()],
    });
    const count = await h.scheduleService.runDue(baseDate);
    expect(count).toBe(0);
    expect(h.schedules.rows).toHaveLength(0);
    expect(h.runs.rows).toHaveLength(0);
    expect(h.stream.sendMessageAndResume).not.toHaveBeenCalled();
  });
});
