import { ErrorCode } from "../../../../common/errors/error-codes";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";
import type { OrchestrationDispatchAgentNodeInput } from "../../dispatch/orchestration-dispatch.port";
import type { OrchestrationNodeRoute } from "../script-sop-transport.adapter";
import { HumanApprovalTransportAdapter } from "../human-approval-transport.adapter";
import {
  GATE_ERROR_CODES,
  gateCheckpointAnchor,
} from "../node-gate-support.util";

/**
 * P4-D · `human_approval` 闸门单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只钉本切片自己的判据：建单/写等待检查点的幂等、approve/deny 的终态与
 * checkpoint/span/budget/lease 收口、红档角色闸、旧 attempt/token 与过期单的
 * 409 零写入、同向重放幂等。真 PG 的约束、并发与真 Nest 装配由
 * `test/orchestration-node-gates.e2e-spec.ts` 覆盖（第 3 级）。
 */

const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const RUN_ID = "66666666-6666-6666-6666-666666666666";
const NODE_ID = "77777777-7777-7777-7777-777777777777";
const AGENT_RUN_ID = "11111111-1111-1111-1111-111111111111";
const EMPLOYEE_ID = "88888888-8888-8888-8888-888888888888";
const ALLOCATION_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const LEASE_ID = "44444444-4444-4444-4444-444444444444";
const TICKET_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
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
}

interface FakeTicket {
  id: string;
  status: string;
  chosen: string | null;
  rationale: string | null;
  needsHuman: boolean;
  slaAt: Date | null;
}

interface GateFake {
  query: jest.Mock;
  transaction: jest.Mock;
  node: FakeNode;
  agentRun: Record<string, unknown> | null;
  ticket: FakeTicket | null;
  lease: { id: string; fencingToken: string } | null;
  checkpoints: Array<{
    seq: number;
    kind: string;
    cursor: Record<string, unknown>;
  }>;
  spans: Array<{ spanId: string; kind: string }>;
  writes: string[];
  reserved: string | null;
  insertedTickets: number;
}

interface FakeInit {
  node?: Partial<FakeNode>;
  ticket?: Partial<FakeTicket> | null;
  lease?: { id: string; fencingToken: string } | null;
  agentRun?: Record<string, unknown> | null;
  reserved?: string | null;
}

function createGateFake(init: FakeInit = {}): GateFake {
  const fake: GateFake = {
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
    ticket:
      init.ticket === null
        ? null
        : {
            id: TICKET_ID,
            status: "proposed",
            chosen: null,
            rationale: null,
            needsHuman: false,
            slaAt: init.node?.slaAt ?? new Date(Date.now() + 600_000),
            ...(init.ticket ?? {}),
          },
    lease:
      init.lease === undefined
        ? { id: LEASE_ID, fencingToken: "7" }
        : init.lease,
    checkpoints: [],
    spans: [],
    writes: [],
    reserved: init.reserved === undefined ? "5.0000" : init.reserved,
    insertedTickets: 0,
    query: jest.fn(),
    transaction: jest.fn(),
  };

  const query = jest.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown> => {
      const w = sql.replace(/\s+/g, " ").trim();
      fake.writes.push(w.slice(0, 60));

      if (w.includes("'forkBudgetReleased'") && w.includes("jsonb_set")) {
        if (
          params[0] !== fake.node.id ||
          fake.node.inputSnapshot.forkBudgetReleased !== undefined
        ) {
          return [];
        }
        fake.node.inputSnapshot = {
          ...fake.node.inputSnapshot,
          forkBudgetReleased: true,
        };
        return [{ id: fake.node.id }];
      }
      if (w.includes("pg_advisory_xact_lock")) return [{ locked: true }];
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("FOR UPDATE")
      ) {
        return [{ ...fake.node }];
      }
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("LIMIT 1")
      ) {
        return [{ ...fake.node }];
      }
      if (w.includes("resource_lease")) {
        return fake.lease ? [{ ...fake.lease }] : [];
      }
      if (w.includes('FROM "employee_decision"')) {
        return fake.ticket ? [{ ...fake.ticket }] : [];
      }
      if (w.includes('INSERT INTO "employee_decision"')) {
        fake.insertedTickets += 1;
        fake.ticket = {
          id: TICKET_ID,
          status: "proposed",
          chosen: null,
          rationale: null,
          needsHuman: Boolean(params[7]),
          slaAt: new Date(String(params[8])),
        };
        return [{ id: TICKET_ID }];
      }
      if (
        w.includes('UPDATE "employee_decision"') &&
        w.includes("\"decided_by\" = 'human'")
      ) {
        if (!fake.ticket || fake.ticket.status !== "proposed") return [];
        fake.ticket.status = "decided";
        fake.ticket.chosen = String(params[1]);
        fake.ticket.rationale = String(params[2]);
        return [{ id: fake.ticket.id, chosen: fake.ticket.chosen }];
      }
      if (
        w.includes('UPDATE "employee_decision"') &&
        w.includes("SET \"status\" = 'applied'")
      ) {
        if (fake.ticket?.status === "decided") fake.ticket.status = "applied";
        return [{ id: TICKET_ID }];
      }
      if (w.includes('SET "sla_at" = $2::timestamptz')) {
        if (fake.node.slaAt) return [];
        fake.node.slaAt = new Date(String(params[1]));
        return [{ slaAt: fake.node.slaAt }];
      }
      if (w.includes('"checkpoint_seq" = $2::int')) {
        const seq = Number(params[1]);
        if (fake.node.state !== "running" || fake.node.checkpointSeq >= seq) {
          return [];
        }
        fake.node.checkpointSeq = seq;
        return [{ checkpointSeq: seq }];
      }
      if (w.includes('INSERT INTO "agent_checkpoint"')) {
        fake.checkpoints.push({
          seq: Number(params[3]),
          kind: String(params[5]),
          cursor: JSON.parse(String(params[6] ?? "{}")),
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
        fake.node.checkpointSeq = Math.max(
          fake.node.checkpointSeq,
          Number(params[3]),
        );
        return [{ checkpointSeq: fake.node.checkpointSeq }];
      }
      if (w.includes('FROM "orchestration_edge"')) return [];
      if (w.includes('UPDATE "orchestration_run"')) return [{ id: params[0] }];
      if (w.includes('SELECT "state" FROM "orchestration_node_run"')) {
        // graph 收束判定：单节点 run 在终态写之后必然全部终态（写 graph.end）。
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
  const fake = createGateFake(init);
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
  const adapter = new HumanApprovalTransportAdapter(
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
  return { nodeType: "human_approval", config, nodeKey: "approve-1" };
}

describe("HumanApprovalTransportAdapter", () => {
  describe("dispatch · 建单 + 等待检查点", () => {
    it("建 1 张 allow/deny 审批单 + await_approval 检查点 + checkpoint.write span，节点保持 running", async () => {
      const { fake, adapter } = makeHarness({ ticket: null });

      await adapter.dispatchApprovalNode(
        portInput(),
        route({ question: "上线吗" }),
      );

      expect(fake.insertedTickets).toBe(1);
      expect(fake.ticket).toMatchObject({
        status: "proposed",
        needsHuman: false,
      });
      expect(fake.checkpoints).toHaveLength(1);
      expect(fake.checkpoints[0].kind).toBe("await_approval");
      expect(fake.checkpoints[0].cursor).toMatchObject({
        approvalKey: gateCheckpointAnchor("human_approval", NODE_RUN_ID, 1),
        decisionId: TICKET_ID,
      });
      expect(fake.spans.map((span) => span.kind)).toEqual(["checkpoint.write"]);
      // 交付 A：等待态不改状态机
      expect(fake.node.state).toBe("running");
    });

    it("重复 dispatch 同一 (node_run, attempt) ⇒ 零新增单据、零新增检查点", async () => {
      const { fake, adapter } = makeHarness({ ticket: null });
      await adapter.dispatchApprovalNode(portInput(), route());
      await adapter.dispatchApprovalNode(portInput(), route());

      expect(fake.insertedTickets).toBe(1);
      expect(fake.checkpoints).toHaveLength(1);
      expect(fake.spans).toHaveLength(1);
    });

    it("红档（config.needsHuman）⇒ 单据 needs_human=true", async () => {
      const { fake, adapter } = makeHarness({ ticket: null });
      await adapter.dispatchApprovalNode(
        portInput(),
        route({ needsHuman: true }),
      );
      expect(fake.ticket?.needsHuman).toBe(true);
    });

    it("既无 sla_at 也无期限配置 ⇒ failTransport 判死（绝不留永久挂起）", async () => {
      const { fake, adapter, completion } = makeHarness({
        node: { slaAt: null },
      });
      await adapter.dispatchApprovalNode(portInput(), route({}));

      expect(completion.failTransport).toHaveBeenCalledTimes(1);
      expect(completion.failTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          nodeRunId: NODE_RUN_ID,
          errorCode: GATE_ERROR_CODES.approvalSlaMissing,
          reason: "human_approval_sla_missing",
        }),
      );
      expect(fake.checkpoints).toHaveLength(0);
    });

    it("节点已终态 ⇒ 零写入（不自作主张建第二张单）", async () => {
      const { fake, adapter } = makeHarness({ node: { state: "succeeded" } });
      await adapter.dispatchApprovalNode(portInput(), route());
      expect(fake.writes.every((w) => !w.startsWith("INSERT"))).toBe(true);
      expect(fake.insertedTickets).toBe(0);
    });
  });

  describe("decide · 终态与留痕", () => {
    it("approve ⇒ succeeded + node_done + node.end span + 预算结算 + 租约释放 + 单据 applied", async () => {
      const { fake, adapter, budget, leases } = makeHarness({
        ticket: { needsHuman: true },
      });

      const result = await adapter.decide({
        nodeRunId: NODE_RUN_ID,
        decision: "allow",
        rationale: "风险可控",
        actor: { principal: "admin", role: "admin" },
      });

      expect(result).toMatchObject({
        action: "succeeded",
        nodeState: "succeeded",
        // 闸门等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还（裁决 3 口径）。
        budgetOp: "release",
        leaseReleased: true,
      });
      expect(fake.node.state).toBe("succeeded");
      expect(fake.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "orchestration_run"'),
        [RUN_ID, "succeeded", "running", null],
      );
      expect(fake.ticket?.status).toBe("applied");
      expect(fake.ticket?.chosen).toBe("allow");
      expect(fake.checkpoints.map((cp) => cp.kind)).toEqual(["node_done"]);
      // 单节点 run：node.end 之后同一事务补写 graph.end。
      expect(fake.spans.map((span) => span.kind)).toEqual([
        "node.end",
        "graph.end",
      ]);
      expect(budget.settle).not.toHaveBeenCalled();
      expect(budget.release).toHaveBeenCalledWith(ALLOCATION_ID, "5.0000");
      expect(leases.release).toHaveBeenCalledWith(LEASE_ID, "7");
    });

    it("deny ⇒ failed + node_failed + 预算退回 + 租约释放", async () => {
      const { fake, adapter, budget } = makeHarness({ ticket: {} });

      const result = await adapter.decide({
        nodeRunId: NODE_RUN_ID,
        decision: "deny",
        rationale: "口径不符",
      });

      expect(result).toMatchObject({ action: "failed", nodeState: "failed" });
      expect(fake.node.state).toBe("failed");
      expect(fake.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "orchestration_run"'),
        [RUN_ID, "failed", "running", null],
      );
      expect(fake.checkpoints.map((cp) => cp.kind)).toEqual(["node_failed"]);
      expect(fake.spans.map((span) => span.kind)).toEqual([
        "node.end",
        "graph.end",
      ]);
      expect(budget.release).toHaveBeenCalledWith(
        ALLOCATION_ID,
        "5.0000",
        expect.anything(),
      );
      expect(budget.settle).not.toHaveBeenCalled();
    });

    it("红档 + 非 ADMIN ⇒ 403 ORCH_INTERVENTION_UNAUTHORIZED 且零写入", async () => {
      const { fake, adapter } = makeHarness({ ticket: { needsHuman: true } });

      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          decision: "allow",
          rationale: "我说了算",
          actor: { principal: "user-1", role: "user" },
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
      });

      expect(fake.node.state).toBe("running");
      expect(fake.checkpoints).toHaveLength(0);
      expect(fake.spans).toHaveLength(0);
    });

    it("同向重复处置 ⇒ idempotent_terminal，零新增副作用（不二次结算）", async () => {
      const { fake, adapter, budget } = makeHarness({
        ticket: { status: "applied", chosen: "allow" },
        node: { state: "succeeded" },
      });

      const result = await adapter.decide({
        nodeRunId: NODE_RUN_ID,
        decision: "allow",
        rationale: "再点一次",
      });

      expect(result.action).toBe("idempotent_terminal");
      expect(budget.settle).not.toHaveBeenCalled();
      expect(fake.checkpoints).toHaveLength(0);
      expect(fake.spans).toHaveLength(0);
    });

    it("反向处置 ⇒ 409 ORCH_INTERVENTION_ALREADY_RESOLVED", async () => {
      const { adapter } = makeHarness({
        ticket: { status: "applied", chosen: "allow" },
        node: { state: "succeeded" },
      });

      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          decision: "deny",
          rationale: "反悔",
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
      });
    });

    it("旧 attempt ⇒ 409 ORCH_CHECKPOINT_FENCED", async () => {
      const { adapter } = makeHarness({ node: { attempt: 2 } });

      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          attempt: 1,
          decision: "allow",
          rationale: "旧轮次",
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
    });

    it("旧 fencing token ⇒ 409 ORCH_CHECKPOINT_FENCED", async () => {
      const { adapter } = makeHarness({
        lease: { id: LEASE_ID, fencingToken: "9" },
      });

      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          decision: "allow",
          rationale: "过期令牌",
          fencingToken: "7",
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
    });

    it("过期单 ⇒ 409 且不写终态、不结算", async () => {
      const past = new Date(Date.now() - 60_000);
      const { fake, adapter, budget } = makeHarness({
        node: { slaAt: past },
        ticket: { slaAt: past },
      });

      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          decision: "allow",
          rationale: "迟到了",
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });

      expect(fake.node.state).toBe("running");
      expect(budget.settle).not.toHaveBeenCalled();
    });

    it("没有审批单 ⇒ 409 ORCH_NODE_NOT_RUNNABLE（未注册的闸门不可处置）", async () => {
      const { adapter } = makeHarness({ ticket: null });
      // AppError 在构造时把原型挂到对应的 Nest 内置异常类上（见 app-error.ts 头注），
      // 故断言 errorCode 而不是 `instanceof AppError`。
      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          decision: "allow",
          rationale: "无单可批",
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      });
    });
  });

  /**
   * W3-7（R39 残余）：闸门裁决事件 `orchestration.gate.decided`（human_approval 路径）。
   * 钉：allow/deny 各发一次、载荷锚点齐全；总线抛错 fail-open；终态重放不重复发。
   */
  describe("W3-7 闸门裁决事件", () => {
    it("approve ⇒ 发一次 gate.decided（gate=human_approval, decision=allow）", async () => {
      const { fake, adapter, eventBus } = makeHarness({
        ticket: { needsHuman: true },
      });

      await adapter.decide({
        nodeRunId: NODE_RUN_ID,
        decision: "allow",
        rationale: "风险可控",
        actor: { principal: "admin", role: "admin" },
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
        gate: "human_approval",
        decision: "allow",
        nodeState: "succeeded",
        attempt: 1,
        decisionId: TICKET_ID,
        decidedAt: expect.any(String),
      });
      expect(fake.node.state).toBe("succeeded");
    });

    it("deny ⇒ 发一次 decision=deny（nodeState=failed）", async () => {
      const { adapter, eventBus } = makeHarness({ ticket: {} });

      await adapter.decide({
        nodeRunId: NODE_RUN_ID,
        decision: "deny",
        rationale: "口径不符",
      });

      expect(eventBus.emit).toHaveBeenCalledTimes(1);
      const [event, payload] = eventBus.emit.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(event).toBe(DOMAIN_EVENTS.ORCH_GATE_DECIDED);
      expect(payload).toMatchObject({
        gate: "human_approval",
        decision: "deny",
        nodeState: "failed",
      });
    });

    it("总线 emit 抛错 ⇒ 主流程仍成功（fail-open，不回滚终态）", async () => {
      const { fake, adapter, eventBus } = makeHarness({
        ticket: { needsHuman: true },
      });
      eventBus.emit.mockImplementationOnce(() => {
        throw new Error("bus down");
      });

      await expect(
        adapter.decide({
          nodeRunId: NODE_RUN_ID,
          decision: "allow",
          rationale: "风险可控",
          actor: { principal: "admin", role: "admin" },
        }),
      ).resolves.toMatchObject({ nodeState: "succeeded" });
      expect(fake.node.state).toBe("succeeded");
    });

    it("终态重放 ⇒ 不重复发事件", async () => {
      const { adapter, eventBus } = makeHarness({
        ticket: { status: "applied", chosen: "allow" },
        node: { state: "succeeded" },
      });

      await adapter.decide({
        nodeRunId: NODE_RUN_ID,
        decision: "allow",
        rationale: "再点一次",
      });

      expect(eventBus.emit).not.toHaveBeenCalled();
    });
  });
});
