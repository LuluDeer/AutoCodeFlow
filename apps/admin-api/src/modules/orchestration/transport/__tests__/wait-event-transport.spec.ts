import { ErrorCode } from "../../../../common/errors/error-codes";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";
import type { OrchestrationDispatchAgentNodeInput } from "../../dispatch/orchestration-dispatch.port";
import type { OrchestrationNodeRoute } from "../script-sop-transport.adapter";
import { WaitEventTransportAdapter } from "../wait-event-transport.adapter";
import {
  GATE_ERROR_CODES,
  gateCheckpointAnchor,
} from "../node-gate-support.util";

/**
 * P4-D · `wait_event` 闸门单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只钉本切片自己的判据：事件键 + 期限的登记幂等、事件到达的终态与
 * checkpoint/span/budget/lease 收口、载荷落 `node_run.result`、重复事件幂等、
 * 事件键不一致 / 迟到事件（escalated）/ 旧 attempt / 旧 token 的 409 零写入。
 * 真实约束、并发与「超时 ⇒ escalated」由
 * `test/orchestration-node-gates.e2e-spec.ts` 用真 PG + 真 Nest 覆盖。
 *
 * 内存替身与 `human-approval-transport.spec.ts` 各自持有一份：两个 spec 都要能被
 * 单独运行，共享一个 helper 会让「跑单文件」变成隐性依赖。
 */

const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const RUN_ID = "66666666-6666-6666-6666-666666666666";
const NODE_ID = "77777777-7777-7777-7777-777777777777";
const AGENT_RUN_ID = "11111111-1111-1111-1111-111111111111";
const EMPLOYEE_ID = "88888888-8888-8888-8888-888888888888";
const ALLOCATION_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const LEASE_ID = "44444444-4444-4444-4444-444444444444";
const TRACE_ID = "trace-gate-unit";

interface FakeNode {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  checkpointSeq: number;
  budgetAllocationId: string | null;
  ownerUserId: number | null;
  inputSnapshot: Record<string, unknown>;
  slaAt: Date | null;
  startedAt: Date | null;
  result: Record<string, unknown> | null;
}

interface EventFake {
  query: jest.Mock;
  transaction: jest.Mock;
  node: FakeNode;
  agentRun: Record<string, unknown> | null;
  lease: { id: string; fencingToken: string } | null;
  checkpoints: Array<{
    seq: number;
    kind: string;
    cursor: Record<string, unknown>;
    payload: Record<string, unknown>;
  }>;
  spans: Array<{ spanId: string; kind: string }>;
  writes: string[];
  reserved: string | null;
  /** 事件投递回执的写入记录（含写入当时的节点状态，用于钉「回执先于终态」）。 */
  receipts: Array<{ receipt: Record<string, unknown>; nodeState: string }>;
}

interface FakeInit {
  node?: Partial<FakeNode>;
  lease?: { id: string; fencingToken: string } | null;
  agentRun?: Record<string, unknown> | null;
  reserved?: string | null;
}

function createEventFake(init: FakeInit = {}): EventFake {
  const fake: EventFake = {
    node: {
      id: NODE_RUN_ID,
      runId: RUN_ID,
      nodeId: NODE_ID,
      state: "running",
      attempt: 1,
      checkpointSeq: 0,
      budgetAllocationId: ALLOCATION_ID,
      ownerUserId: null,
      inputSnapshot: {},
      slaAt: new Date(Date.now() + 600_000),
      startedAt: new Date(),
      result: null,
      ...(init.node ?? {}),
    },
    agentRun:
      init.agentRun === undefined
        ? {
            agentRunId: AGENT_RUN_ID,
            employeeId: EMPLOYEE_ID,
            cloneId: null,
            sessionId: null,
            threadId: null,
            workItemId: "99999999-9999-9999-9999-999999999999",
            attempt: 1,
            state: "running",
          }
        : init.agentRun,
    lease:
      init.lease === undefined
        ? { id: LEASE_ID, fencingToken: "7" }
        : init.lease,
    checkpoints: [],
    spans: [],
    writes: [],
    receipts: [],
    reserved: init.reserved === undefined ? "5.0000" : init.reserved,
    query: jest.fn(),
    transaction: jest.fn(),
  };

  const query = jest.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown> => {
      const w = sql.replace(/\s+/g, " ").trim();
      fake.writes.push(w.slice(0, 60));

      if (w.includes("pg_advisory_xact_lock")) return [{ locked: true }];
      if (w.includes("resource_lease")) {
        return fake.lease ? [{ ...fake.lease }] : [];
      }
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("FOR UPDATE")
      ) {
        return [{ ...fake.node }];
      }
      if (w.includes('SELECT "result" FROM "orchestration_node_run"')) {
        return [{ result: fake.node.result }];
      }
      // 事件投递回执：`result` 的 jsonb 合并写，只在节点仍 running 时生效。
      if (
        w.includes('UPDATE "orchestration_node_run"') &&
        w.includes('jsonb_typeof("result")')
      ) {
        if (fake.node.state !== "running") return [];
        const receipt = JSON.parse(String(params[1] ?? "{}"));
        fake.node.result = { ...(fake.node.result ?? {}), ...receipt };
        fake.receipts.push({ receipt, nodeState: fake.node.state });
        return [{ id: fake.node.id }];
      }
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("LIMIT 1")
      ) {
        return [{ ...fake.node }];
      }
      if (w.includes('"checkpoint_seq" = $2::int')) {
        const seq = Number(params[1]);
        if (fake.node.state !== "running" || fake.node.checkpointSeq >= seq) {
          return [];
        }
        fake.node.checkpointSeq = seq;
        return [{ checkpointSeq: seq }];
      }
      if (w.includes('SET "sla_at" = $2::timestamptz')) {
        if (fake.node.slaAt) return [];
        fake.node.slaAt = new Date(String(params[1]));
        return [{ slaAt: fake.node.slaAt }];
      }
      if (w.includes('INSERT INTO "agent_checkpoint"')) {
        fake.checkpoints.push({
          seq: Number(params[3]),
          kind: String(params[5]),
          cursor: JSON.parse(String(params[6] ?? "{}")),
          payload: JSON.parse(String(params[7] ?? "{}")),
        });
        return [{ seq: Number(params[3]) }];
      }
      if (w.includes('FROM "agent_checkpoint"')) {
        const latest = [...fake.checkpoints].sort((a, b) => b.seq - a.seq)[0];
        return latest
          ? [{ kind: latest.kind, seq: latest.seq, cursor: latest.cursor }]
          : [];
      }
      if (w.includes('FROM "agent_run"')) {
        return fake.agentRun ? [{ ...fake.agentRun }] : [];
      }
      if (w.includes('FROM "orchestration_run"')) {
        return [{ traceId: TRACE_ID, state: "running" }];
      }
      if (
        w.includes('UPDATE "orchestration_node_run"') &&
        w.includes('"state" = $2')
      ) {
        if (fake.node.state !== "running") return [];
        fake.node.state = String(params[1]);
        fake.node.result = JSON.parse(String(params[2] ?? "{}"));
        fake.node.checkpointSeq = Math.max(
          fake.node.checkpointSeq,
          Number(params[3]),
        );
        return [{ checkpointSeq: fake.node.checkpointSeq }];
      }
      if (w.includes('FROM "orchestration_edge"')) return [];
      if (w.includes('UPDATE "orchestration_run"')) return [{ id: params[0] }];
      if (w.includes('SELECT "state" FROM "orchestration_node_run"')) {
        return [{ state: fake.node.state }];
      }
      if (w.includes('UPDATE "agent_run"')) {
        if (fake.agentRun) fake.agentRun.state = String(params[1]);
        return fake.agentRun ? [{ id: AGENT_RUN_ID }] : [];
      }
      if (w.includes("budget_allocation")) {
        return fake.reserved
          ? [{ id: ALLOCATION_ID, reserved: fake.reserved }]
          : [];
      }
      if (w.includes('INSERT INTO "orchestration_trace_span"')) {
        fake.spans.push({
          spanId: String(params[2]),
          kind: String(params[15]),
        });
        return [];
      }
      throw new Error("fake db: 未覆盖的 SQL → " + w.slice(0, 120));
    },
  );

  fake.query = query;
  fake.transaction = jest.fn(
    async (work: (manager: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  ) as unknown as jest.Mock;
  return fake;
}

function makeHarness(init: FakeInit = {}) {
  const fake = createEventFake(init);
  const budget = {
    settle: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const leases = { release: jest.fn(async () => undefined) };
  const completion = {
    failTransport: jest.fn(async () => ({
      nodeRunId: NODE_RUN_ID,
      agentRunId: AGENT_RUN_ID,
      nodeState: "failed",
      checkpointSeq: 1,
      won: true,
      budgetOp: "release",
      leaseReleased: true,
    })),
  };
  const eventBus = { emit: jest.fn() };
  const adapter = new WaitEventTransportAdapter(
    { query: fake.query, transaction: fake.transaction } as never,
    budget as never,
    leases as never,
    completion as never,
    eventBus as never,
  );
  return { fake, budget, leases, completion, adapter, eventBus };
}

function portInput(
  overrides: Partial<OrchestrationDispatchAgentNodeInput> = {},
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: NODE_RUN_ID,
    runId: RUN_ID,
    nodeId: NODE_ID,
    attempt: 1,
    agentRunId: AGENT_RUN_ID,
    workItemId: "99999999-9999-9999-9999-999999999999",
    employeeId: EMPLOYEE_ID,
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: ALLOCATION_ID,
    traceId: TRACE_ID,
    inputSnapshot: {},
    lease: { leaseId: LEASE_ID, fencingToken: 7 },
    correlationId: null,
    ...overrides,
  };
}

function route(
  config: Record<string, unknown> | null = {},
): OrchestrationNodeRoute {
  return { nodeType: "wait_event", config, nodeKey: "wait-1" };
}

describe("WaitEventTransportAdapter", () => {
  describe("dispatch · 登记事件键 + 期限", () => {
    it("写 await_approval 检查点（cursor.eventKey）+ checkpoint.write span，节点保持 running", async () => {
      const { fake, adapter } = makeHarness();

      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "pull_request.merged" }),
      );

      expect(fake.checkpoints).toHaveLength(1);
      expect(fake.checkpoints[0].kind).toBe("await_approval");
      expect(fake.checkpoints[0].cursor).toMatchObject({
        eventKey: "pull_request.merged",
        approvalKey: gateCheckpointAnchor("wait_event", NODE_RUN_ID, 1),
      });
      expect(fake.spans.map((span) => span.kind)).toEqual(["checkpoint.write"]);
      expect(fake.node.state).toBe("running");
    });

    it("事件键取自 input_snapshot.params.eventKey（节点配置缺省时）", async () => {
      const { fake, adapter } = makeHarness({
        node: { inputSnapshot: { params: { eventKey: "deploy.done" } } },
      });

      await adapter.dispatchWaitEventNode(portInput(), route({}));

      expect(fake.checkpoints[0].cursor).toMatchObject({
        eventKey: "deploy.done",
      });
    });

    it("重复 dispatch ⇒ 零新增检查点", async () => {
      const { fake, adapter } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );

      expect(fake.checkpoints).toHaveLength(1);
      expect(fake.spans).toHaveLength(1);
    });

    it("没有事件键 ⇒ failTransport 判死（不留永不唤醒的等待）", async () => {
      const { fake, adapter, completion } = makeHarness();

      await adapter.dispatchWaitEventNode(portInput(), route({}));

      expect(completion.failTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: GATE_ERROR_CODES.eventKeyMissing,
          reason: "wait_event_key_missing",
        }),
      );
      expect(fake.checkpoints).toHaveLength(0);
    });

    it("没有期限 ⇒ failTransport 判死", async () => {
      const { adapter, completion } = makeHarness({ node: { slaAt: null } });

      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );

      expect(completion.failTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: GATE_ERROR_CODES.eventSlaMissing,
        }),
      );
    });
  });

  describe("deliverEvent · 终态与幂等", () => {
    it("事件到达 ⇒ succeeded + node_done + 载荷落 result + 预算结算 + 租约释放", async () => {
      const { fake, adapter, budget, leases } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );

      const result = await adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
        payload: { mergeCommit: "abc123", files: 3 },
      });

      expect(result).toMatchObject({
        action: "succeeded",
        nodeState: "succeeded",
        // 等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还（裁决 3 口径）。
        budgetOp: "release",
        leaseReleased: true,
      });
      expect(fake.node.state).toBe("succeeded");
      expect(fake.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "orchestration_run"'),
        [RUN_ID, "succeeded", "running", null],
      );
      expect(fake.node.result).toMatchObject({
        gate: "wait_event",
        eventKey: "e.done",
        eventPayload: { mergeCommit: "abc123", files: 3 },
      });
      expect(fake.checkpoints.map((cp) => cp.kind)).toEqual([
        "await_approval",
        "node_done",
      ]);
      expect(fake.spans.map((span) => span.kind)).toEqual([
        "checkpoint.write",
        "node.end",
        "graph.end",
      ]);
      // 回执：事件已到达的持久事实，形状由 recordWaitEventDeliveryReceipt() 定义。
      expect(fake.receipts).toHaveLength(1);
      expect(fake.receipts[0].receipt).toMatchObject({
        gate: "wait_event",
        gateDeliveryReceipt: "delivered",
        eventKey: "e.done",
        eventPayload: { mergeCommit: "abc123", files: 3 },
        attempt: 1,
      });
      // 回执写在节点仍 running 时生效 ⇒ 先于终态写；终态写把 result 整体替换，
      // 回执因此消失（收口后的节点不会再进自愈候选集）。
      expect(fake.receipts[0].nodeState).toBe("running");
      expect(fake.node.result).not.toHaveProperty("gateDeliveryReceipt");
      expect(budget.settle).not.toHaveBeenCalled();
      expect(budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
      expect(leases.release).toHaveBeenCalledWith(LEASE_ID, "7");
    });

    it("同一事件重复到达 ⇒ idempotent_terminal，零新增副作用", async () => {
      const { fake, adapter, budget } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );
      await adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
      });
      budget.settle.mockClear();

      const second = await adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
      });

      expect(second.action).toBe("idempotent_terminal");
      expect(budget.settle).not.toHaveBeenCalled();
      // 重复投递不再写回执（只在 running 时写一次）。
      expect(fake.receipts).toHaveLength(1);
      expect(fake.checkpoints).toHaveLength(2);
      expect(fake.spans).toHaveLength(3);
    });

    it("事件键与登记不一致 ⇒ 409 零写入", async () => {
      const { fake, adapter } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );

      await expect(
        adapter.deliverEvent({ nodeRunId: NODE_RUN_ID, eventKey: "other" }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
      expect(fake.node.state).toBe("running");
      expect(fake.checkpoints).toHaveLength(1);
    });

    it("SLA 已过但节点仍 running（扫描宽限窗内）⇒ 迟到事件 409 event_expired，零写入", async () => {
      const past = new Date(Date.now() - 60_000);
      const { fake, adapter, budget } = makeHarness({ node: { slaAt: past } });
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );

      await expect(
        adapter.deliverEvent({ nodeRunId: NODE_RUN_ID, eventKey: "e.done" }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
        params: expect.objectContaining({ reason: "event_expired" }),
      });
      expect(fake.node.state).toBe("running");
      expect(budget.settle).not.toHaveBeenCalled();
      expect(budget.release).not.toHaveBeenCalled();
    });

    it("超时后节点已 escalated ⇒ 迟到事件 409，不偷偷放行", async () => {
      const { fake, adapter } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );
      // SLA 扫描（sweepSlaBreaches）把节点升成 escalated：不再 running。
      fake.node.state = "escalated";

      await expect(
        adapter.deliverEvent({ nodeRunId: NODE_RUN_ID, eventKey: "e.done" }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
      });
      expect(fake.node.state).toBe("escalated");
    });

    it("旧 attempt 的事件 ⇒ 409 ORCH_CHECKPOINT_FENCED", async () => {
      const { adapter, fake } = makeHarness({ node: { attempt: 2 } });
      await expect(
        adapter.deliverEvent({
          nodeRunId: NODE_RUN_ID,
          eventKey: "e.done",
          attempt: 1,
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
      expect(fake.node.state).toBe("running");
    });

    it("显式旧 fencing token ⇒ 409 ORCH_CHECKPOINT_FENCED", async () => {
      const { adapter } = makeHarness({
        lease: { id: LEASE_ID, fencingToken: "9" },
      });
      await expect(
        adapter.deliverEvent({
          nodeRunId: NODE_RUN_ID,
          eventKey: "e.done",
          fencingToken: "7",
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
    });

    it("未登记的节点（没有等待检查点）⇒ 409 gate_not_registered", async () => {
      const { fake, adapter } = makeHarness();
      await expect(
        adapter.deliverEvent({ nodeRunId: NODE_RUN_ID, eventKey: "e.done" }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
      expect(fake.node.state).toBe("running");
    });
  });

  /**
   * W3-7（R39 残余）：闸门裁决事件 `orchestration.gate.decided`（wait_event 路径）。
   */
  describe("W3-7 闸门裁决事件", () => {
    it("事件到达 ⇒ 发一次 gate.decided（gate=wait_event, decision=delivered, eventKey 落载荷）", async () => {
      const { fake, adapter, eventBus } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );

      await adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
        payload: { mergeCommit: "abc123" },
      });

      expect(eventBus.emit).toHaveBeenCalledTimes(1);
      const [event, payload] = eventBus.emit.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(event).toBe(DOMAIN_EVENTS.ORCH_GATE_DECIDED);
      expect(payload).toMatchObject({
        nodeRunId: NODE_RUN_ID,
        runId: RUN_ID,
        nodeId: NODE_ID,
        gate: "wait_event",
        decision: "delivered",
        nodeState: "succeeded",
        attempt: 1,
        eventKey: "e.done",
        decidedAt: expect.any(String),
      });
      expect(fake.node.state).toBe("succeeded");
    });

    it("总线 emit 抛错 ⇒ 主流程仍成功（fail-open）", async () => {
      const { fake, adapter, eventBus } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );
      eventBus.emit.mockImplementationOnce(() => {
        throw new Error("bus down");
      });

      await expect(
        adapter.deliverEvent({ nodeRunId: NODE_RUN_ID, eventKey: "e.done" }),
      ).resolves.toMatchObject({ nodeState: "succeeded" });
      expect(fake.node.state).toBe("succeeded");
    });

    it("同一事件重复到达 ⇒ 事件只发一次（第二拍终态早退，不重复发）", async () => {
      const { adapter, eventBus } = makeHarness();
      await adapter.dispatchWaitEventNode(
        portInput(),
        route({ eventKey: "e.done" }),
      );
      await adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
      });
      await adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
      });

      expect(eventBus.emit).toHaveBeenCalledTimes(1);
    });
  });
});
