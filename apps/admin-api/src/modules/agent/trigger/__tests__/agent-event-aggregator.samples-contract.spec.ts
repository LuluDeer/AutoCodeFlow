import { ConfigService } from "@nestjs/config";

import { AgentTriggerService } from "../agent-trigger.service";
import { AgentEventAggregator } from "../agent-event-aggregator.service";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";

/**
 * 契约级测试：incident 聚合会话 `contextJson.samples` 的字段形状。
 *
 * ## 写入路径（按调用顺序，均由源码审计定位）
 *  1. 发布点：`task.service.emitTerminalEvent`（execution.failed）/
 *     `executor.service.emitExecutorOffline`（executor.offline）构造事件载荷；
 *  2. `AgentTriggerService.onExecutionFailed / onExecutorOffline` 把原始载荷
 *     原样交给 `aggregator.observe(...)`；
 *  3. `AgentEventAggregator` 只按窗口累积、取前 5 条，**不改写载荷字段**；
 *  4. `handleEvent` 把 `trigger.samples` 写进 incident 会话 `context.samples`，
 *     并置 `aggregated: true`（agent-trigger.service.ts:342-350）。
 *
 * ## 覆盖边界
 * 本套件在「会话创建边界」处断言：不接真 DB / Redis / BullMQ / HTTP，
 * sessions 仓储与队列均为内存替身。发布点内部的 `?? null` / `?? taskName`
 * 兜底表达式位于 task.service / executor.service 的私有方法内，不在本套件
 * 执行面内；其语义在审计报告中按源码行号钉住。
 */

function makeHarness(aggregatorConfig: Record<string, unknown> = {}) {
  const bus = { on: jest.fn(), off: jest.fn() };
  const queue = { add: jest.fn(async () => undefined) };
  const sessions = {
    create: jest.fn(async (v: Record<string, unknown>) => ({
      id: "s-new",
      ...v,
    })),
  };
  const scheduler = { getStats: jest.fn(() => ({ isLeader: true })) };
  const config = {
    get: jest.fn((key: string) => {
      if (key === "agent.trigger.enabled") return undefined; // 默认开
      if (key.startsWith("agent.trigger.")) return aggregatorConfig[key];
      return undefined;
    }),
  };
  const aggregator = new AgentEventAggregator(
    config as unknown as ConfigService,
  );
  const svc = new AgentTriggerService(
    sessions as never,
    aggregator,
    scheduler as never,
    bus as never,
    config as unknown as ConfigService,
    queue as never,
    undefined,
  );
  return { svc, bus, queue, sessions, aggregator };
}

/** 注册事件处理器（走真实 onModuleInit 接线），返回 handler 映射。 */
function wired(aggregatorConfig?: Record<string, unknown>) {
  const h = makeHarness(aggregatorConfig);
  h.svc.onModuleInit();
  const handlers = new Map<string, (e: unknown) => Promise<void>>();
  for (const call of h.bus.on.mock.calls) {
    handlers.set(call[0] as string, call[1] as (e: unknown) => Promise<void>);
  }
  return { ...h, handlers };
}

/** 取最近一次 sessions.create 收到的会话输入里的 context。 */
function lastCreatedContext(sessions: { create: jest.Mock }) {
  const calls = sessions.create.mock.calls;
  const input = calls[calls.length - 1][0];
  return input.context as Record<string, unknown>;
}

/** 取 context.samples 的第一条样本。 */
function firstSample(
  context: Record<string, unknown>,
): Record<string, unknown> {
  const samples = context.samples as unknown[];
  return samples[0] as Record<string, unknown>;
}

describe("samples 契约 · execution.failed", () => {
  it("样本原样保留 errorMessage / taskId / taskName，并进入 incident 会话 context.samples", async () => {
    const h = wired({ "agent.trigger.threshold": 1 });
    const failed = h.handlers.get(DOMAIN_EVENTS.EXECUTION_FAILED)!;
    await failed({
      executionId: "exec-1",
      taskId: "task-1",
      taskName: "对账批处理",
      status: "failed",
      failureReason: "script_error",
      errorMessage: "ReferenceError: x is not defined",
      finishedAt: "2026-12-05T00:00:00.000Z",
    });

    expect(h.sessions.create).toHaveBeenCalledTimes(1);
    const context = lastCreatedContext(h.sessions);
    expect(context.aggregated).toBe(true);
    expect(context.eventType).toBe("execution.failed");
    expect(Array.isArray(context.samples)).toBe(true);

    const sample = firstSample(context);
    // 字段必须真实存在：改名 / 删键会让 hasOwnProperty 为 false（空断言挡不住改名，这里能挡住）
    expect(Object.prototype.hasOwnProperty.call(sample, "errorMessage")).toBe(
      true,
    );
    expect(Object.prototype.hasOwnProperty.call(sample, "taskId")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(sample, "taskName")).toBe(true);
    expect(sample.errorMessage).toBe("ReferenceError: x is not defined");
    expect(sample.taskId).toBe("task-1");
    expect(sample.taskName).toBe("对账批处理");
  });

  it("空值语义：taskId 源为 null 时样本里是 null（不是空串、不是缺字段）", async () => {
    const h = wired({ "agent.trigger.threshold": 1 });
    await h.handlers.get(DOMAIN_EVENTS.EXECUTION_FAILED)!({
      executionId: "exec-2",
      taskId: null,
      taskName: "级联清理残留任务",
      errorMessage: "任务已被级联清理",
      finishedAt: "2026-12-05T00:00:00.000Z",
    });

    const sample = firstSample(lastCreatedContext(h.sessions));
    expect(Object.prototype.hasOwnProperty.call(sample, "taskId")).toBe(true);
    expect(sample.taskId).toBeNull();
    expect(sample.taskId).not.toBe("");
  });

  it("空值语义：回调未上报 errorMessage 时内存值为 undefined；JSON 序列化（jsonb 落库/回读等价路径）后字段丢弃", async () => {
    const h = wired({ "agent.trigger.threshold": 1 });
    await h.handlers.get(DOMAIN_EVENTS.EXECUTION_FAILED)!({
      executionId: "exec-3",
      taskId: "task-3",
      taskName: "无错误文案的失败",
      status: "failed",
      // 等价 emitTerminalEvent 的 `errorMessage: cb.errorMessage`：回调未上报时
      // 字面量仍显式赋 undefined（不是缺键）
      errorMessage: undefined,
      finishedAt: "2026-12-05T00:00:00.000Z",
    });

    const sample = firstSample(lastCreatedContext(h.sessions));
    // 内存态：键仍在，值为 undefined —— 不是 null、不是空串
    expect(Object.prototype.hasOwnProperty.call(sample, "errorMessage")).toBe(
      true,
    );
    expect(sample.errorMessage).toBeUndefined();
    expect(sample.errorMessage).not.toBeNull();
    expect(sample.errorMessage).not.toBe("");
    // jsonb 落库/回读等价路径：JSON.stringify 丢弃 undefined 键
    const roundTripped = JSON.parse(JSON.stringify(sample));
    expect(
      Object.prototype.hasOwnProperty.call(roundTripped, "errorMessage"),
    ).toBe(false);
  });

  it("空值语义：taskName 为空串时原样保留（?? 只兜底 null/undefined，不把空串改写）", async () => {
    const h = wired({ "agent.trigger.threshold": 1 });
    await h.handlers.get(DOMAIN_EVENTS.EXECUTION_FAILED)!({
      executionId: "exec-4",
      taskId: "task-4",
      taskName: "",
      errorMessage: "x",
      finishedAt: "2026-12-05T00:00:00.000Z",
    });

    const sample = firstSample(lastCreatedContext(h.sessions));
    expect(sample.taskName).toBe("");
  });
});

describe("samples 契约 · executor.offline", () => {
  it("样本原样保留 address / appName，并进入 incident 会话 context.samples", async () => {
    // 离线事件阈值由 handleEvent 的 thresholdOverride=1 覆盖，配置阈值不参与
    const h = wired({ "agent.trigger.threshold": 3 });
    await h.handlers.get(DOMAIN_EVENTS.EXECUTOR_OFFLINE)!({
      executorId: "exec-uuid-1",
      appName: "desktop-agent",
      address: "office:8002",
      occurredAt: "2026-12-05T00:00:00.000Z",
    });

    expect(h.sessions.create).toHaveBeenCalledTimes(1);
    const context = lastCreatedContext(h.sessions);
    expect(context.aggregated).toBe(true);
    expect(context.eventType).toBe("executor.offline");

    const sample = firstSample(context);
    expect(Object.prototype.hasOwnProperty.call(sample, "address")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(sample, "appName")).toBe(true);
    expect(sample.address).toBe("office:8002");
    expect(sample.appName).toBe("desktop-agent");
  });

  it("空值语义：appName 源缺失时内存值为 undefined；JSON 序列化后字段丢弃（不是 null/空串）", async () => {
    const h = wired();
    await h.handlers.get(DOMAIN_EVENTS.EXECUTOR_OFFLINE)!({
      executorId: "exec-uuid-2",
      address: "office:8003",
      // 等价 emitExecutorOffline 的 `appName: executor.appName`：源行缺列时显式 undefined
      appName: undefined,
      occurredAt: "2026-12-05T00:00:00.000Z",
    });

    const sample = firstSample(lastCreatedContext(h.sessions));
    expect(Object.prototype.hasOwnProperty.call(sample, "appName")).toBe(true);
    expect(sample.appName).toBeUndefined();
    expect(sample.appName).not.toBeNull();
    expect(sample.appName).not.toBe("");
    const roundTripped = JSON.parse(JSON.stringify(sample));
    expect(Object.prototype.hasOwnProperty.call(roundTripped, "appName")).toBe(
      false,
    );
  });

  it("离线载荷同形完整：executorId / occurredAt 一并进入样本", async () => {
    const h = wired();
    await h.handlers.get(DOMAIN_EVENTS.EXECUTOR_OFFLINE)!({
      executorId: "exec-uuid-3",
      appName: "x",
      address: "office:8004",
      occurredAt: "2026-12-05T00:00:00.000Z",
    });

    const sample = firstSample(lastCreatedContext(h.sessions));
    expect(sample.executorId).toBe("exec-uuid-3");
    expect(sample.occurredAt).toBe("2026-12-05T00:00:00.000Z");
  });
});

describe("samples 契约 · 聚合器透传（不重排样本形状）", () => {
  const config = { get: jest.fn(() => undefined) };
  const aggregator = new AgentEventAggregator(
    config as unknown as ConfigService,
  );

  afterEach(() => aggregator.reset());

  it("execution.failed 载荷原样进入 trigger.samples，键集合不增不减", () => {
    const payload = {
      executionId: "e-1",
      taskId: "t-1",
      taskName: "n",
      errorMessage: "boom",
    };
    const verdict = aggregator.observe("execution.failed", "t-1", payload, 1);
    expect(verdict.action).toBe("fire");
    if (verdict.action === "fire") {
      expect(verdict.trigger.samples).toHaveLength(1);
      expect(verdict.trigger.samples[0]).toEqual(payload);
      expect(Object.keys(verdict.trigger.samples[0] as object).sort()).toEqual(
        Object.keys(payload).sort(),
      );
    }
  });

  it("executor.offline 载荷原样进入 trigger.samples，键集合不增不减", () => {
    const payload = {
      executorId: "x",
      appName: "y",
      address: "a:1",
      occurredAt: "z",
    };
    const verdict = aggregator.observe("executor.offline", "a:1", payload, 1);
    expect(verdict.action).toBe("fire");
    if (verdict.action === "fire") {
      expect(verdict.trigger.samples[0]).toEqual(payload);
      expect(Object.keys(verdict.trigger.samples[0] as object).sort()).toEqual(
        Object.keys(payload).sort(),
      );
    }
  });
});
