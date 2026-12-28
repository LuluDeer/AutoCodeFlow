import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
import {
  DELEGATION_COMPLETED_NOTIFICATION_KIND,
  DelegationRunFinishedListener,
} from "../delegation-run-finished.listener";
import type { EmployeeDelegation } from "../entities/employee-delegation.entity";
import type { EmployeeDelegationEvent } from "../entities/employee-delegation-event.entity";
import type { OrchestrationRun } from "../../orchestration/entities/orchestration-run.entity";
import type { EmployeeGrant } from "../../employee/entities/employee-grant.entity";

/**
 * W40-4（X-5）委派结果回流 listener 单测（内存替身，未接真实 PG）。
 *
 * 覆盖：source=delegation ⇒ 收口 + 双通知；source 非 delegation ⇒ 零动作；
 * 重复事件幂等（第二条事件不写事件行、不发通知）；listener 抛错不外泄。
 */

const RUN_ID = "run-1";
const DELEGATION_ID = "dlg-1";
const FROM_USER = 2; // 发起人 alice
const OTHER_OPERATOR = 3; // 委派方员工的另一名持有者 bob

type Criteria = Record<string, unknown>;

function matches(row: Record<string, unknown>, criteria: Criteria): boolean {
  return Object.entries(criteria).every(([key, want]) => {
    const got = row[key];
    if (typeof want === "object" && want !== null && "value" in want) {
      // 兼容 TypeORM In(...)：替身声明最小面，只认数组形态
      const values = (want as { value: unknown[] }).value;
      return Array.isArray(values) && values.includes(got);
    }
    return got === want;
  });
}

interface Harness {
  bus: {
    handlers: Map<string, (payload: unknown) => unknown>;
    on(event: string, cb: (payload: unknown) => unknown): void;
    emit(event: string, payload: unknown): unknown;
  };
  listener: DelegationRunFinishedListener;
  delegations: {
    rows: EmployeeDelegation[];
    updates: Array<{ criteria: Criteria; patch: Record<string, unknown> }>;
  };
  events: { rows: EmployeeDelegationEvent[] };
  notifications: { create: jest.Mock };
  warn: jest.Mock;
}

function baseDelegation(
  over: Partial<EmployeeDelegation> = {},
): EmployeeDelegation {
  return {
    id: DELEGATION_ID,
    fromEmployeeId: "emp-A",
    toEmployeeId: "emp-B",
    fromUserId: FROM_USER,
    rootId: DELEGATION_ID,
    depth: 1,
    parentDelegationId: null,
    title: "把季度对账交给你",
    handoffNote: "正文",
    expectedOutcome: null,
    status: "accepted",
    workItemId: "wi-1",
    decidedByUserId: null,
    decidedAt: null,
    rejectReason: null,
    returnReason: null,
    dueAt: null,
    dispatchStatus: "dispatched",
    orchestrationRunId: RUN_ID,
    nodeRunId: "nr-1",
    dispatchedAt: new Date("2026-12-20T00:00:00Z"),
    dispatchLastError: null,
    createdAt: new Date("2026-12-20T00:00:00Z"),
    updatedAt: new Date("2026-12-20T00:00:00Z"),
    version: 1,
    ...over,
  } as EmployeeDelegation;
}

function baseRun(snapshot: Record<string, unknown>): OrchestrationRun {
  return {
    id: RUN_ID,
    graphId: "g-1",
    graphVersion: 1,
    rootWorkItemId: "wi-1",
    traceId: "t-1",
    state: "succeeded",
    idempotencyKey: `delegation:${DELEGATION_ID}`,
    contextSnapshot: snapshot,
    startedAt: null,
    finishedAt: new Date("2026-12-26T00:00:00Z"),
    createdAt: new Date("2026-12-20T00:00:00Z"),
  } as OrchestrationRun;
}

function makeHarness(opts: {
  delegation?: EmployeeDelegation;
  run?: OrchestrationRun | null;
  runThrows?: boolean;
  grants?: Array<Partial<EmployeeGrant>>;
}): Harness {
  const delegation = opts.delegation ?? baseDelegation();
  const run =
    opts.run === null
      ? null
      : (opts.run ??
        baseRun({ source: "delegation", delegationId: DELEGATION_ID }));

  const delegations = {
    rows: [delegation],
    updates: [] as Array<{
      criteria: Criteria;
      patch: Record<string, unknown>;
    }>,
  };
  const events = { rows: [] as EmployeeDelegationEvent[] };
  const notifications = { create: jest.fn(async () => ({ id: "note-1" })) };
  const warn = jest.fn();

  const runsRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      if (opts.runThrows) throw new Error("db down");
      return run && run.id === where.id ? run : null;
    }),
  };
  const delegationsRepo = {
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        delegations.rows.find((r) => r.id === where.id) ?? null,
    ),
    update: jest.fn(
      async (criteria: Criteria, patch: Record<string, unknown>) => {
        delegations.updates.push({ criteria, patch });
        const row = delegations.rows.find((r) =>
          matches(r as unknown as Record<string, unknown>, criteria),
        );
        if (!row) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      },
    ),
  };
  const eventsRepo = {
    create: (input: Partial<EmployeeDelegationEvent>) =>
      ({
        ...input,
        createdAt: new Date("2026-12-26T00:00:01Z"),
      }) as EmployeeDelegationEvent,
    save: jest.fn(async (row: EmployeeDelegationEvent) => {
      events.rows.push(row);
      return row;
    }),
  };
  const grantsRepo = {
    find: jest.fn(async ({ where }: { where: Criteria }) =>
      (opts.grants ?? []).filter((g) =>
        matches(g as unknown as Record<string, unknown>, where),
      ),
    ),
  };

  const handlers = new Map<string, (payload: unknown) => unknown>();
  const bus = {
    handlers,
    on: (event: string, cb: (payload: unknown) => unknown) => {
      handlers.set(event, cb);
    },
    emit: (event: string, payload: unknown) => handlers.get(event)?.(payload),
  };

  const listener = new DelegationRunFinishedListener(
    bus as never,
    runsRepo as never,
    delegationsRepo as never,
    eventsRepo as never,
    grantsRepo as never,
    notifications as never,
  );
  // logger 是私有只读字段：替身上换掉 warn，避免测试输出噪音（断言仍走它）。
  (listener as unknown as { logger: { warn: jest.Mock } }).logger = { warn };

  return { bus, listener, delegations, events, notifications, warn };
}

function emitFinished(h: Harness, payload: Record<string, unknown> = {}) {
  return h.bus.emit(DOMAIN_EVENTS.ORCH_RUN_FINISHED, {
    runId: RUN_ID,
    state: "succeeded",
    finishedAt: "2026-12-26T00:00:00.000Z",
    ...payload,
  }) as Promise<void>;
}

describe("委派结果回流 listener (W40-4 · X-5)", () => {
  it("source=delegation：accepted→completed（系统身份），两条站内通知各带 delegationId", async () => {
    const h = makeHarness({
      grants: [
        {
          id: "grant-1",
          employeeId: "emp-A",
          userId: FROM_USER,
          principalKind: "user",
          status: "active",
          expiryAt: null,
        },
        {
          id: "grant-2",
          employeeId: "emp-A",
          userId: OTHER_OPERATOR,
          principalKind: "user",
          status: "active",
          expiryAt: null,
        },
      ],
    });
    h.listener.onModuleInit();
    await emitFinished(h);

    // ① 条件写只认 accepted，落系统身份 + version 自增
    expect(h.delegations.updates).toHaveLength(1);
    expect(h.delegations.updates[0].criteria).toEqual({
      id: DELEGATION_ID,
      status: "accepted",
    });
    expect(h.delegations.updates[0].patch).toMatchObject({
      status: "completed",
      decidedByUserId: null,
    });
    expect(typeof h.delegations.updates[0].patch.version).toBe("function");

    // ② 时间线一行，actor 是系统（null）
    expect(h.events.rows).toHaveLength(1);
    expect(h.events.rows[0]).toMatchObject({
      delegationId: DELEGATION_ID,
      actorUserId: null,
      action: "complete",
      fromStatus: "accepted",
      toStatus: "completed",
    });

    // ③ 双通知：发起人 + 员工的操作者（发起人重复持有 grant 时去重）
    expect(h.notifications.create).toHaveBeenCalledTimes(2);
    expect(h.notifications.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: FROM_USER,
        kind: DELEGATION_COMPLETED_NOTIFICATION_KIND,
        payload: expect.objectContaining({
          delegationId: DELEGATION_ID,
          fromEmployeeId: "emp-A",
          orchestrationRunId: RUN_ID,
          runState: "succeeded",
        }),
      }),
    );
    expect(h.notifications.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ userId: OTHER_OPERATOR }),
    );
  });

  it("source 非 delegation：零动作（不写库、不发通知）", async () => {
    const h = makeHarness({
      run: baseRun({ source: "manual", delegationId: DELEGATION_ID }),
    });
    h.listener.onModuleInit();
    await emitFinished(h);

    expect(h.delegations.updates).toHaveLength(0);
    expect(h.events.rows).toHaveLength(0);
    expect(h.notifications.create).not.toHaveBeenCalled();
  });

  it("快照缺 delegationId 或 run 不存在：零动作", async () => {
    const booking = makeHarness({ run: baseRun({ source: "delegation" }) });
    booking.listener.onModuleInit();
    await emitFinished(booking);
    expect(booking.delegations.updates).toHaveLength(0);

    const missing = makeHarness({ run: null });
    missing.listener.onModuleInit();
    await emitFinished(missing);
    expect(missing.delegations.updates).toHaveLength(0);
    expect(missing.notifications.create).not.toHaveBeenCalled();
  });

  it("重复事件幂等：第二次不写事件行、不发通知", async () => {
    const h = makeHarness({
      grants: [
        {
          id: "grant-1",
          employeeId: "emp-A",
          userId: OTHER_OPERATOR,
          principalKind: "user",
          status: "active",
          expiryAt: null,
        },
      ],
    });
    h.listener.onModuleInit();
    await emitFinished(h);
    await emitFinished(h);

    expect(h.delegations.updates).toHaveLength(2); // 两次都尝试，第二次命中 0 行
    expect(h.events.rows).toHaveLength(1);
    expect(h.notifications.create).toHaveBeenCalledTimes(2); // 仅第一拍的两个人
  });

  it("委派已不在 accepted（如归档撤回）：收口命中 0 行，不发通知", async () => {
    const h = makeHarness({
      delegation: baseDelegation({ status: "cancelled" }),
    });
    h.listener.onModuleInit();
    await emitFinished(h);

    expect(h.events.rows).toHaveLength(0);
    expect(h.notifications.create).not.toHaveBeenCalled();
  });

  it("listener 抛错不外泄：reject 不外抛，只 warn", async () => {
    const h = makeHarness({ runThrows: true });
    h.listener.onModuleInit();
    await expect(emitFinished(h)).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(String(h.warn.mock.calls[0][0])).toContain("fail-open");
  });
});
