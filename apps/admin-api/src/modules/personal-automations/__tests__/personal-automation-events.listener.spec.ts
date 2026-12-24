/**
 * R44-W8：领域事件 → 个人自动化 `dispatchEvent` 接线单测（真实 DomainEventBus +
 * 假 PersonalAutomationsService + 假 DataSource，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  - `execution.failed` → `task_failed`，owner 由 DataSource 回查
 *    `tasks.ownerUserId`，查不到 / 非数字 / 查询异常不分发；
 *  - `agent.approval.requested` → `approval_pending`，仅数字 owner 分发；
 *  - `approval.decided` → 带数字 owner 分发，无 owner 不分发；
 *  - `kb.comment.mentioned` → 逐 mentionUserIds 分发 `mention`；
 *  - `viaRelay: true` 一律跳过（跨实例副作用恰好一次）；
 *  - 监听/分发异常不抛出（fail-open）。
 */
import {
  DOMAIN_EVENTS,
  type DomainEventName,
  type AgentApprovalRequestedEventPayload,
  type ApprovalDecidedEventPayload,
  type ExecutionTerminalEventPayload,
  type KbCommentMentionedEventPayload,
} from "../../../common/events/domain-events";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import {
  assertAutomationEventCatalog,
  AUTOMATION_EVENT_BINDINGS,
  AUTOMATION_EVENT_BINDING_BY_NAME,
  type AutomationEventBinding,
} from "../personal-automation-event-catalog";
import { PersonalAutomationEventsListener } from "../personal-automation-events.listener";
import { PERSONAL_AUTOMATION_TRIGGER_TYPES } from "../entities/personal-automation.entity";
import type { PersonalAutomationsService } from "../personal-automations.service";

const OCCURRED_AT = "2026-12-24T10:00:00.000Z";

function terminalPayload(
  over: Partial<ExecutionTerminalEventPayload> = {},
): ExecutionTerminalEventPayload {
  return {
    executionId: "exec-1",
    taskId: "task-1",
    taskName: "备份任务",
    status: "failed",
    failureReason: "unknown",
    finishedAt: OCCURRED_AT,
    ...over,
  };
}

function approvalRequestedPayload(
  over: Partial<AgentApprovalRequestedEventPayload> = {},
): AgentApprovalRequestedEventPayload {
  return {
    approvalKey: "appr-1",
    sessionId: "sess-1",
    toolName: "shell_exec",
    owner: "7",
    occurredAt: OCCURRED_AT,
    ...over,
  };
}

function approvalDecidedPayload(
  over: Partial<ApprovalDecidedEventPayload & { owner?: string }> = {},
): ApprovalDecidedEventPayload & { owner?: string } {
  return {
    approvalKey: "appr-1",
    status: "granted",
    decidedBy: "admin",
    occurredAt: OCCURRED_AT,
    ...over,
  };
}

function mentionPayload(
  over: Partial<KbCommentMentionedEventPayload> = {},
): KbCommentMentionedEventPayload {
  return {
    commentId: "cmt-1",
    docId: "doc-1",
    authorUserId: "1",
    mentionUserIds: ["7", "8"],
    occurredAt: OCCURRED_AT,
    ...over,
  };
}

/** 把微任务队列排空，让 listener 内的 `void .then(...)` / `void dispatchEvent(...)` 全部落定。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function makeHarness(
  opts: {
    ownerRows?: Array<{ ownerUserId: unknown }> | Error;
    dispatchImpl?: (...args: unknown[]) => Promise<unknown> | unknown;
  } = {},
) {
  const bus = new DomainEventBus();
  const dispatchEvent = jest.fn(
    opts.dispatchImpl ?? (async () => ({ matched: 0, runs: [] })),
  );
  const automations = {
    dispatchEvent,
  } as unknown as PersonalAutomationsService;
  const query = jest.fn(async () => {
    if (opts.ownerRows instanceof Error) throw opts.ownerRows;
    return opts.ownerRows ?? [{ ownerUserId: "42" }];
  });
  const dataSource = { query } as never;
  const listener = new PersonalAutomationEventsListener(
    automations,
    bus,
    dataSource,
  );
  listener.onModuleInit();
  return { bus, dispatchEvent, query, dataSource, listener };
}

describe("PersonalAutomationEventsListener —— 领域事件接线", () => {
  it("execution.failed → 回查 tasks.ownerUserId 并按 task_failed 分发", async () => {
    const h = makeHarness({ ownerRows: [{ ownerUserId: 42 }] });
    const payload = terminalPayload({ status: "timeout" });

    expect(h.bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, payload)).toBe(true);
    await flush();

    expect(h.query).toHaveBeenCalledTimes(1);
    expect(h.query).toHaveBeenCalledWith(
      `SELECT "ownerUserId" FROM "tasks" WHERE "id" = $1 LIMIT 1`,
      ["task-1"],
    );
    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(h.dispatchEvent).toHaveBeenCalledWith("42", "task_failed", {
      source: "execution.failed",
      executionId: "exec-1",
      taskId: "task-1",
      taskName: "备份任务",
      status: "timeout",
    });
  });

  it("agent.approval.requested → 仅数字 owner 分发 approval_pending", async () => {
    const h = makeHarness();
    const payload = approvalRequestedPayload({ owner: "7" });

    h.bus.emit(DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED, payload);
    await flush();

    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(h.dispatchEvent).toHaveBeenCalledWith("7", "approval_pending", {
      source: "agent.approval.requested",
      approvalKey: "appr-1",
      sessionId: "sess-1",
      toolName: "shell_exec",
    });
  });

  it("agent.approval.requested → 非数字 / 空 owner 不分发", async () => {
    const h = makeHarness();
    for (const owner of [null, "", "admin", "7abc", "1.5"]) {
      h.dispatchEvent.mockClear();
      h.bus.emit(
        DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
        approvalRequestedPayload({ owner }),
      );
      await flush();
      expect(h.dispatchEvent).not.toHaveBeenCalled();
    }
  });

  it("approval.decided → 带数字 owner 时分发；无 owner / 非数字不分发", async () => {
    const h = makeHarness();
    h.bus.emit(
      DOMAIN_EVENTS.APPROVAL_DECIDED,
      approvalDecidedPayload({ owner: "7", status: "denied" }),
    );
    await flush();

    expect(h.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(h.dispatchEvent).toHaveBeenCalledWith("7", "approval_pending", {
      source: "approval.decided",
      approvalKey: "appr-1",
      status: "denied",
      decidedBy: "admin",
    });

    h.dispatchEvent.mockClear();
    h.bus.emit(DOMAIN_EVENTS.APPROVAL_DECIDED, approvalDecidedPayload());
    h.bus.emit(
      DOMAIN_EVENTS.APPROVAL_DECIDED,
      approvalDecidedPayload({ owner: "admin" }),
    );
    await flush();
    expect(h.dispatchEvent).not.toHaveBeenCalled();
  });

  it("kb.comment.mentioned → 逐 mentionUserIds 分发 mention，非法 id 跳过", async () => {
    const h = makeHarness();
    h.bus.emit(
      DOMAIN_EVENTS.KB_COMMENT_MENTIONED,
      mentionPayload({ mentionUserIds: ["7", "8", "ghost", ""] }),
    );
    await flush();

    expect(h.dispatchEvent).toHaveBeenCalledTimes(2);
    expect(h.dispatchEvent).toHaveBeenNthCalledWith(1, "7", "mention", {
      source: "kb.comment.mentioned",
      commentId: "cmt-1",
      docId: "doc-1",
      authorUserId: "1",
    });
    expect(h.dispatchEvent).toHaveBeenNthCalledWith(
      2,
      "8",
      "mention",
      expect.objectContaining({ source: "kb.comment.mentioned" }),
    );
  });

  it("viaRelay: true 全部跳过（五类事件零分发、零回查）", async () => {
    const h = makeHarness();
    h.bus.emit(
      DOMAIN_EVENTS.EXECUTION_FAILED,
      terminalPayload({ viaRelay: true }),
    );
    h.bus.emit(
      DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
      approvalRequestedPayload({ viaRelay: true }),
    );
    h.bus.emit(
      DOMAIN_EVENTS.APPROVAL_DECIDED,
      approvalDecidedPayload({ owner: "7", viaRelay: true }),
    );
    h.bus.emit(
      DOMAIN_EVENTS.KB_COMMENT_MENTIONED,
      mentionPayload({ viaRelay: true }),
    );
    await flush();

    expect(h.query).not.toHaveBeenCalled();
    expect(h.dispatchEvent).not.toHaveBeenCalled();
  });

  it("监听与分发异常不抛出（fail-open，总线主链不受影响）", async () => {
    // 异步 reject 由 listener 的 safeDispatch 兜底（不能只靠 DomainEventBus：
    // listener 用 void 触发 dispatchEvent，总线拿不到内部 Promise 的 rejection）。
    const h = makeHarness({
      dispatchImpl: async () => {
        throw new Error("dispatch boom");
      },
    });
    expect(() =>
      h.bus.emit(
        DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
        approvalRequestedPayload(),
      ),
    ).not.toThrow();
    expect(() =>
      h.bus.emit(DOMAIN_EVENTS.KB_COMMENT_MENTIONED, mentionPayload()),
    ).not.toThrow();
    expect(() =>
      h.bus.emit(
        DOMAIN_EVENTS.APPROVAL_DECIDED,
        approvalDecidedPayload({ owner: "7" }),
      ),
    ).not.toThrow();
    await flush();
    expect(h.dispatchEvent).toHaveBeenCalledTimes(4);

    // 同步抛错同样被总线吞掉，且不会阻断后续事件派发。
    const syncThrow = makeHarness({
      dispatchImpl: () => {
        throw new Error("sync boom");
      },
    });
    expect(() =>
      syncThrow.bus.emit(
        DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
        approvalRequestedPayload(),
      ),
    ).not.toThrow();
    await flush();
    expect(syncThrow.dispatchEvent).toHaveBeenCalledTimes(1);

    // 回查 dataSource.query 同步抛错同样被 resolveFailedOwner 的 try/catch 吞掉。
    const queryThrow = makeHarness({ ownerRows: new Error("db down") });
    expect(() =>
      queryThrow.bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, terminalPayload()),
    ).not.toThrow();
    await flush();
    expect(queryThrow.dispatchEvent).not.toHaveBeenCalled();
  });

  it("dataSource 缺席时失败事件不抛、不分发（fail-open 降级）", async () => {
    const bus = new DomainEventBus();
    const dispatchEvent = jest.fn(async () => ({ matched: 0, runs: [] }));
    const listener = new PersonalAutomationEventsListener(
      { dispatchEvent } as unknown as PersonalAutomationsService,
      bus,
    );
    listener.onModuleInit();

    expect(() =>
      bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, terminalPayload()),
    ).not.toThrow();
    await flush();
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});

describe("PersonalAutomationEventsListener —— 事件目录与启动自检", () => {
  const declaredEvents = Object.values(DOMAIN_EVENTS) as DomainEventName[];
  const validTriggers = new Set<string>(PERSONAL_AUTOMATION_TRIGGER_TYPES);

  it("映射表覆盖全部 DOMAIN_EVENTS，无漏无多无重复", () => {
    expect(AUTOMATION_EVENT_BINDINGS).toHaveLength(declaredEvents.length);
    expect(new Set(AUTOMATION_EVENT_BINDINGS.map((b) => b.event)).size).toBe(
      declaredEvents.length,
    );
    expect(AUTOMATION_EVENT_BINDINGS.map((b) => b.event).sort()).toEqual(
      [...declaredEvents].sort(),
    );
    expect(
      Object.prototype.hasOwnProperty.call(
        AUTOMATION_EVENT_BINDING_BY_NAME,
        DOMAIN_EVENTS.EXECUTION_FAILED,
      ),
    ).toBe(true);
    expect(
      AUTOMATION_EVENT_BINDING_BY_NAME[DOMAIN_EVENTS.EXECUTION_FAILED],
    ).toBe(
      AUTOMATION_EVENT_BINDINGS.find(
        (b) => b.event === DOMAIN_EVENTS.EXECUTION_FAILED,
      ),
    );
    for (const event of declaredEvents) {
      expect(
        AUTOMATION_EVENT_BINDING_BY_NAME[event].reason.length,
      ).toBeGreaterThan(0);
    }
  });

  it("四条已接线事件对应 triggerType 准确，其余均为 null 并写明暂不触发理由", () => {
    const expected: Record<string, string | null> = {
      [DOMAIN_EVENTS.EXECUTION_FAILED]: "task_failed",
      [DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED]: "approval_pending",
      [DOMAIN_EVENTS.APPROVAL_DECIDED]: "approval_pending",
      [DOMAIN_EVENTS.KB_COMMENT_MENTIONED]: "mention",
    };
    const bound = AUTOMATION_EVENT_BINDINGS.filter(
      (b) => b.triggerType !== null,
    );
    expect(bound).toHaveLength(4);
    for (const binding of bound) {
      expect(binding.triggerType).toBe(expected[binding.event]);
      expect(validTriggers.has(binding.triggerType)).toBe(true);
    }
    for (const binding of AUTOMATION_EVENT_BINDINGS) {
      if (binding.triggerType === null) {
        expect(binding.reason).toContain("暂不触发个人自动化");
      }
    }
  });

  it("assertAutomationEventCatalog 在现行目录上通过", () => {
    expect(() => assertAutomationEventCatalog()).not.toThrow();
  });

  it("自检在缺项 / 多项 / 非法 triggerType / 重复事件时抛错", () => {
    const original = [...AUTOMATION_EVENT_BINDINGS];
    const mutableBindings =
      AUTOMATION_EVENT_BINDINGS as AutomationEventBinding[];
    const setBindings = (next: AutomationEventBinding[]): void => {
      mutableBindings.splice(0, mutableBindings.length, ...next);
    };
    try {
      setBindings(
        original.filter((b) => b.event !== DOMAIN_EVENTS.EXECUTION_FAILED),
      );
      expect(() => assertAutomationEventCatalog()).toThrow(
        /missing=.*execution\.failed/,
      );

      setBindings([
        ...original,
        {
          event: "unknown.event" as DomainEventName,
          triggerType: null,
          reason: "多余事件",
        },
      ]);
      expect(() => assertAutomationEventCatalog()).toThrow(
        /extra=.*unknown\.event/,
      );

      setBindings(
        original.map((b) =>
          b.event === DOMAIN_EVENTS.EXECUTION_FAILED
            ? { ...b, triggerType: "bogus_trigger" as never }
            : b,
        ),
      );
      expect(() => assertAutomationEventCatalog()).toThrow(
        /invalid triggerType "bogus_trigger"/,
      );

      setBindings([...original, original[0]]);
      expect(() => assertAutomationEventCatalog()).toThrow(/duplicate event/);
    } finally {
      setBindings(original);
    }
    expect(() => assertAutomationEventCatalog()).not.toThrow();
  });

  it("按表订阅：仅绑定事件被监听，未知事件与 null 条目不触发", async () => {
    const h = makeHarness();
    const boundEvents = AUTOMATION_EVENT_BINDINGS.filter(
      (b) => b.triggerType !== null,
    ).map((b) => b.event);
    for (const event of declaredEvents) {
      expect(h.bus.listenerCount(event)).toBe(
        boundEvents.includes(event) ? 1 : 0,
      );
    }

    h.bus.emit("unknown.event" as DomainEventName, {});
    h.bus.emit(DOMAIN_EVENTS.EXECUTION_COMPLETED, terminalPayload());
    h.bus.emit(DOMAIN_EVENTS.ORCH_RUN_FINISHED, {
      runId: "run-1",
      state: "succeeded",
      finishedAt: OCCURRED_AT,
    });
    await flush();
    expect(h.dispatchEvent).not.toHaveBeenCalled();
  });
});
