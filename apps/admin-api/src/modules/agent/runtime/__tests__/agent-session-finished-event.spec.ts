/**
 * A2A P0-2：`agent.session.finished` 的发布点钉住。
 *
 * 只钉三件在发布点上会真的坏掉的事（不追覆盖率）：
 * 1. 条件写**赢家**才发（并发输家不得让订阅方收到两次「同一会话结束」）；
 * 2. 载荷只带标识与状态（不带 resultJson / summary / errorMessage 正文）；
 * 3. bus 缺席（单独装配）与崩溃清扫绕过 finish() 两条路径的行为都不退化。
 */
import { AgentSessionService } from "../agent-session.service";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";

const SESSION_ROW = {
  id: "s-1",
  kind: "employee",
  status: "running",
  waitingFor: null,
  totalSteps: 3,
  totalTokensIn: 10,
  totalTokensOut: 20,
  resultJson: { conclusion: "ok" },
  summary: "done",
  errorMessage: null,
};

function harness(
  updateResult: { affected: number } = { affected: 1 },
  withBus = true,
) {
  const sessions = {
    findOne: jest.fn(async () => ({ ...SESSION_ROW })),
    update: jest.fn(async () => updateResult),
    find: jest.fn(async () => [{ id: "s-1", kind: "employee" }]),
    // 事件表写入走 QueryBuilder；本 spec 不关心 seq 分配 —— 让它抛，
    // tryAppendEvent 自身是旁路（会 warn 并返回 null），正好顺带证明
    // 「事件表失败不影响终态发布」。
    createQueryBuilder: jest.fn(() => {
      throw new Error("no agent_events in this harness");
    }),
  };
  const steps = { find: jest.fn(async () => []) };
  const toolCalls = { find: jest.fn(async () => []), update: jest.fn() };
  const budget = { resolveBudget: jest.fn(() => ({})) };
  const notify = {
    sessionFinished: jest.fn(async () => undefined),
    staleSweepConverged: jest.fn(async () => undefined),
  };
  const bus = { emit: jest.fn(() => true) };
  const svc = withBus
    ? new AgentSessionService(
        sessions as never,
        steps as never,
        toolCalls as never,
        budget as never,
        notify as never,
        null,
        null,
        bus as never,
      )
    : new AgentSessionService(
        sessions as never,
        steps as never,
        toolCalls as never,
        budget as never,
        notify as never,
      );
  return { svc, sessions, notify, bus };
}

/** 第一次 emit 的 (事件名, 载荷)。jest.Mock 的 calls 是裸 unknown[]，这里只做一次收窄。 */
function firstEmit(emit: jest.Mock): [string, Record<string, unknown>] {
  const calls = emit.mock.calls as unknown as Array<
    [string, Record<string, unknown>]
  >;
  return calls[0];
}

describe("A2A P0-2 agent.session.finished 发布点", () => {
  it("finish 条件写赢家：恰好发布一次，且只带标识与状态", async () => {
    const h = harness();
    await h.svc.finish("s-1", "succeeded");

    expect(h.bus.emit).toHaveBeenCalledTimes(1);
    const [event, payload] = firstEmit(h.bus.emit);
    expect(event).toBe(DOMAIN_EVENTS.AGENT_SESSION_FINISHED);
    expect(payload).toMatchObject({
      sessionId: "s-1",
      kind: "employee",
      state: "succeeded",
    });
    expect(typeof payload.finishedAt).toBe("string");
    // 会话正文三列不得进事件（要外发第三方 + 落 outbox）。
    expect(payload).not.toHaveProperty("summary");
    expect(payload).not.toHaveProperty("resultJson");
    expect(payload).not.toHaveProperty("errorMessage");
  });

  it("条件写输家（并发已被别人收敛）：零发布、零通知", async () => {
    const h = harness({ affected: 0 });
    await h.svc.finish("s-1", "failed");

    expect(h.bus.emit).not.toHaveBeenCalled();
    expect(h.notify.sessionFinished).not.toHaveBeenCalled();
  });

  it("bus 缺席（单独装配的单测 / 局部 bootstrap）：finish 正常返回，不抛", async () => {
    const h = harness({ affected: 1 }, false);
    await expect(h.svc.finish("s-1", "succeeded")).resolves.toBeUndefined();
    expect(h.notify.sessionFinished).toHaveBeenCalledTimes(1);
  });

  it("崩溃清扫绕开 finish()：同样发布 failed 终态（外部不能对崩溃静默）", async () => {
    const h = harness();
    const swept = await h.svc.sweepStaleRunning();

    expect(swept).toEqual(["s-1"]);
    const [event, payload] = firstEmit(h.bus.emit);
    expect(event).toBe(DOMAIN_EVENTS.AGENT_SESSION_FINISHED);
    expect(payload).toMatchObject({ sessionId: "s-1", state: "failed" });
  });
});
