/**
 * W3-3 · AgentDeliveryService 单测（内存替身，不连 PG/Redis）。
 *
 * 钉住：
 *  ① 计划校验：once 必须有未来时间；cron 表达式必须可解析；
 *  ② Leader 门禁：非 Leader 扫描短路，不读表；
 *  ③ 原子认领：CAS affected=1 才投递，并发第二副本 affected=0 不重投；
 *  ④ 投递失败留痕 lastError / failureCount，不向上抛；
 *  ⑤ 归属：非本人任务 404。
 */
import { ErrorCode } from "../../../../common/errors/error-codes";
import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AgentDeliveryService } from "../agent-delivery.service";
import type { AgentScheduledDelivery } from "../entities/agent-scheduled-delivery.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentEventStreamService } from "../../runtime/agent-event-stream.service";
import type { LeaderGateService } from "../../../../common/leader-gate/leader-gate.service";

const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

function makeRow(
  overrides: Partial<AgentScheduledDelivery> = {},
): AgentScheduledDelivery {
  return {
    id: "77777777-7777-4111-8777-777777777777",
    sessionId: "11111111-1111-4111-8111-111111111111",
    createdBy: "user:11",
    prompt: "到点继续推进",
    scheduleType: "once",
    runAt: new Date(Date.now() + 60_000),
    cronExpression: null,
    timezone: null,
    enabled: true,
    nextRunAt: new Date(Date.now() + 60_000),
    lastRunAt: null,
    lastDeliveredAt: null,
    status: "active",
    lastError: null,
    failureCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as AgentScheduledDelivery;
}

function buildSvc(
  repo: Record<string, unknown>,
  sessions: Record<string, unknown>,
  stream: Record<string, unknown>,
  leaderGate?: Partial<LeaderGateService>,
) {
  return new AgentDeliveryService(
    repo as never,
    sessions as unknown as AgentSessionService,
    stream as unknown as AgentEventStreamService,
    leaderGate as unknown as LeaderGateService,
  );
}

describe("AgentDeliveryService · 创建校验", () => {
  const session = {
    id: "11111111-1111-4111-8111-111111111111",
    createdBy: "user:11",
  };

  it("once 过去时间拒绝", async () => {
    const svc = buildSvc(
      { save: jest.fn(), create: jest.fn((x) => x) },
      { requireById: jest.fn(async () => session) },
      {},
    );
    await expect(
      svc.create(
        session.id,
        {
          prompt: "t",
          scheduleType: "once",
          runAt: new Date(Date.now() - 10_000).toISOString(),
        },
        OWNER,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
  });

  it("once 缺 runAt 拒绝", async () => {
    const svc = buildSvc(
      { save: jest.fn(), create: jest.fn((x) => x) },
      { requireById: jest.fn(async () => session) },
      {},
    );
    await expect(
      svc.create(session.id, { prompt: "t", scheduleType: "once" }, OWNER),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
  });

  it("cron 非法表达式拒绝", async () => {
    const svc = buildSvc(
      { save: jest.fn(), create: jest.fn((x) => x) },
      { requireById: jest.fn(async () => session) },
      {},
    );
    await expect(
      svc.create(
        session.id,
        {
          prompt: "t",
          scheduleType: "cron",
          cronExpression: "not a cron",
        },
        OWNER,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
  });

  it("cron 缺表达式拒绝", async () => {
    const svc = buildSvc(
      { save: jest.fn(), create: jest.fn((x) => x) },
      { requireById: jest.fn(async () => session) },
      {},
    );
    await expect(
      svc.create(session.id, { prompt: "t", scheduleType: "cron" }, OWNER),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
  });
});

describe("AgentDeliveryService · Leader 门禁与原子认领", () => {
  it("非 Leader 扫描短路，不读表", async () => {
    const find = jest.fn();
    const svc = buildSvc({ find }, {}, {}, { isLeader: false });
    await svc.scanDue();
    expect(find).not.toHaveBeenCalled();
  });

  it("once 任务：并发第二副本 affected=0，只投递一次", async () => {
    const row = makeRow();
    const update = jest
      .fn()
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValueOnce({ affected: 0 });
    const sendMessageAndResume = jest.fn(async () => ({
      sessionId: row.sessionId,
      status: "pending",
      stepSeq: 1,
      action: "enqueued",
    }));
    const svc = buildSvc(
      { update, findOneByOrFail: jest.fn(async () => row) },
      {},
      { sendMessageAndResume },
      { isLeader: true },
    );

    const claim = (r: AgentScheduledDelivery, now: Date) =>
      (
        svc as unknown as {
          claim(r: AgentScheduledDelivery, now: Date): Promise<boolean>;
        }
      ).claim.call(svc, r, now);
    const now = new Date();
    const first = await claim(row, now);
    const second = await claim(row, now);
    expect(first).toBe(true);
    expect(second).toBe(false);

    // 与扫描器一致：只有认领成功才投递。
    if (first) await (svc as any).dispatch(row, now);
    if (second) await (svc as any).dispatch(row, now);
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
  });

  it("cron 认领成功后推进 nextRunAt 到下一个落点", async () => {
    const row = makeRow({
      scheduleType: "cron",
      cronExpression: "*/5 * * * *",
      runAt: null,
    });
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const svc = buildSvc({ update }, {}, {}, { isLeader: true });
    const claimed = await (
      svc as unknown as {
        claim(r: AgentScheduledDelivery, now: Date): Promise<boolean>;
      }
    ).claim.call(svc, row, new Date());
    expect(claimed).toBe(true);
    const patch = update.mock.calls[0][1];
    expect(patch.nextRunAt).toBeInstanceOf(Date);
    expect(patch.lastRunAt).toBeInstanceOf(Date);
  });

  it("投递异常：留痕 lastError 与 failureCount，不抛错", async () => {
    const row = makeRow();
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const sendMessageAndResume = jest.fn(async () => {
      throw new Error("queue unavailable");
    });
    const svc = buildSvc(
      { update },
      {},
      { sendMessageAndResume },
      { isLeader: true },
    );
    await expect(
      (svc as any).dispatch(row, new Date()),
    ).resolves.toBeUndefined();
    const patch = update.mock.calls[update.mock.calls.length - 1][1];
    expect(patch.lastError).toContain("queue unavailable");
    expect(patch.failureCount).toBe(1);
  });
});

describe("AgentDeliveryService · 归属", () => {
  it("非本人任务读取 404", async () => {
    const row = makeRow({ createdBy: "user:99" });
    const findOneBy = jest.fn(async () => row);
    const svc = buildSvc({ findOneBy }, {}, {}, { isLeader: true });
    await expect(svc.get(row.id, OWNER)).rejects.toMatchObject({
      errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND,
    });
  });

  it("ADMIN 可读他人任务", async () => {
    const admin = { ...OWNER, id: 1, role: UserRole.ADMIN };
    const row = makeRow({ createdBy: "user:99" });
    const findOneBy = jest.fn(async () => row);
    const svc = buildSvc({ findOneBy }, {}, {}, { isLeader: true });
    await expect(svc.get(row.id, admin)).resolves.toBe(row);
  });
});
