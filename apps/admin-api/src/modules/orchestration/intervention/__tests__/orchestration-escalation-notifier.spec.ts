/**
 * P4-E · 升级待处置通知接线的单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只证明**分支逻辑**：占位条件写的赢家/输家、同一 attempt 只发一次、静默不占位、
 * 投递失败 fail-open（吞异常 + 告警日志）、以及 reconciler 的 SLA sweep 真的调到了
 * 通知服务。真实 PG 上「判据键真的落进 result」由
 * `test/orchestration-escalation-notify.e2e-spec.ts` 覆盖。
 */
import { Logger } from "@nestjs/common";

import { OrchestrationEscalationNotifierService } from "../orchestration-escalation-notifier.service";
import { OrchestrationNodeReconcilerService } from "../../transport/orchestration-node-reconciler.service";
import {
  ESCALATE_SLA_BREACH_SQL,
  SELECT_SLA_BREACHED_NODES_SQL,
  slaBreachSpanId,
} from "../../transport/sla-scan.util";

const NODE_RUN = "77777777-7777-7777-7777-777777777777";
const RUN = "88888888-8888-8888-8888-888888888888";

interface FakeNodeRow {
  id: string;
  runId: string;
  attempt: number;
  state: string;
  slaAt: Date | null;
  result: Record<string, unknown> | null;
}

function nodeRowOf(over: Partial<FakeNodeRow> = {}): FakeNodeRow {
  return {
    id: NODE_RUN,
    runId: RUN,
    attempt: 1,
    state: "escalated",
    slaAt: new Date("2026-12-15T00:30:00.000Z"),
    result: { slaBreachedAt: "2026-12-15T01:00:00.000Z" },
    ...over,
  };
}

interface HarnessOptions {
  nodes?: FakeNodeRow[];
  /** 待处置计数/列表查询抛错（验证载荷降级）。 */
  failPendingView?: boolean;
  /** 占位条件写抛错（验证 fail-open）。 */
  failClaim?: boolean;
}

function makeHarness(options: HarnessOptions = {}) {
  const nodes: FakeNodeRow[] = (options.nodes ?? [nodeRowOf()]).map((n) => ({
    ...n,
  }));
  const claims: Array<{ nodeRunId: string; attempt: number }> = [];
  const order: string[] = [];

  const query = jest.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown> => {
      const w = sql.replace(/\s+/g, " ").trim();

      // 占位条件写：只有「此前没有为这个 attempt 发过」才 affected=1。
      if (w.includes("escalationNotifiedAttempt") && w.includes("UPDATE")) {
        order.push("claim");
        if (options.failClaim) throw new Error("claim failed");
        const row = nodes.find((n) => n.id === String(params[0]));
        if (!row) return [];
        const attempt = Number(params[1]);
        if (
          String(row.result?.escalationNotifiedAttempt ?? "") ===
          String(attempt)
        ) {
          return [];
        }
        row.result = {
          ...(row.result ?? {}),
          escalationNotifiedAttempt: attempt,
          escalationNotifiedAt: String(params[2]),
        };
        claims.push({ nodeRunId: row.id, attempt });
        return [{ id: row.id }];
      }
      // 待处置计数
      if (w.includes("count(*)::int")) {
        if (options.failPendingView) throw new Error("count failed");
        return [{ total: nodes.filter((n) => n.state === "escalated").length }];
      }
      // 待处置列表（单行：最久未处置）
      if (w.includes('LEFT JOIN "orchestration_node"')) {
        if (options.failPendingView) throw new Error("list failed");
        const head = nodes
          .filter((n) => n.state === "escalated")
          .sort(
            (a, b) => (a.slaAt?.getTime() ?? 0) - (b.slaAt?.getTime() ?? 0),
          )[0];
        if (!head) return [];
        return [
          {
            nodeRunId: head.id,
            runId: head.runId,
            nodeId: "99999999-9999-9999-9999-999999999999",
            state: head.state,
            attempt: head.attempt,
            slaAt: head.slaAt,
            result: head.result,
            assignedEmployeeId: null,
            ownerUserId: null,
            dedupeKey: "dk",
            runState: "running",
            traceId: "trace-notify",
            nodeKey: "n1",
            nodeType: "employee_node",
          },
        ];
      }
      throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 140)}`);
    },
  );

  const notifications = {
    isSilenced: jest.fn((_taskId?: string, _level?: string) => false),
    sendAll: jest.fn(async (_payload: unknown) => {
      order.push("send");
      return {} as Record<string, string>;
    }),
  };

  const service = new OrchestrationEscalationNotifierService(
    { query } as never,
    notifications as never,
  );
  return { service, nodes, claims, order, notifications };
}

describe("OrchestrationEscalationNotifierService（升级 → 通知）", () => {
  const NOW = new Date("2026-12-15T01:05:00.000Z");

  it("升级发生 ⇒ 发一次通知，载荷来自既有装配点且带结构化事实", async () => {
    const h = makeHarness();

    const outcome = await h.service.notifyEscalation(
      { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
      NOW,
    );

    expect(outcome).toBe("sent");
    expect(h.notifications.sendAll).toHaveBeenCalledTimes(1);
    const payload = h.notifications.sendAll.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      level: string;
      vars: Record<string, unknown>;
    };
    expect(payload.level).toBe("warning");
    expect(payload.title).toContain("orchestration escalation pending");
    // 数目与「最久未处置」取自与待处置视图同一份 SQL（页面与告警口径一致）。
    expect(payload.vars.pendingCount).toBe(1);
    expect(payload.vars.oldestNodeRunId).toBe(NODE_RUN);
    expect(payload.vars.oldestNodeKey).toBe("n1");
  });

  it("先占位后投递：claim 早于 sendAll（并发只有一个赢家）", async () => {
    const h = makeHarness();
    await h.service.notifyEscalation(
      { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
      NOW,
    );
    expect(h.order).toEqual(["claim", "send"]);
  });

  it("同一 node_run + 同一 attempt 重复升级 ⇒ 只发一次（去重事实在 result 上）", async () => {
    const h = makeHarness();

    expect(
      await h.service.notifyEscalation(
        { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
        NOW,
      ),
    ).toBe("sent");
    expect(
      await h.service.notifyEscalation(
        { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
        new Date(NOW.getTime() + 60_000),
      ),
    ).toBe("duplicate");

    expect(h.notifications.sendAll).toHaveBeenCalledTimes(1);
    expect(h.claims).toHaveLength(1);
    expect(h.nodes[0].result?.escalationNotifiedAttempt).toBe(1);
    // 既有完成回写事实不被覆盖（result 用 || 合并）。
    expect(h.nodes[0].result?.slaBreachedAt).toBe("2026-12-15T01:00:00.000Z");
  });

  it("attempt 变了 ⇒ 允许再发（去重粒度是 node_run + attempt）", async () => {
    const h = makeHarness({
      nodes: [
        nodeRowOf({ attempt: 2, result: { escalationNotifiedAttempt: 1 } }),
      ],
    });
    const outcome = await h.service.notifyEscalation(
      { nodeRunId: NODE_RUN, runId: RUN, attempt: 2 },
      NOW,
    );
    expect(outcome).toBe("sent");
    expect(h.notifications.sendAll).toHaveBeenCalledTimes(1);
  });

  it("通知失败不阻断升级：fail-open（吞异常 + 告警日志），不抛也不重发", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const h = makeHarness();
    h.notifications.sendAll.mockRejectedValueOnce(new Error("channel down"));

    const outcome = await h.service.notifyEscalation(
      { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
      NOW,
    );

    expect(outcome).toBe("failed");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "orchestration escalation notify failed (fail-open)",
      ),
    );
    // 占位在投递之前写入 ⇒ 渠道抖动不会变成通知风暴。
    expect(h.claims).toHaveLength(1);
    expect(
      await h.service.notifyEscalation(
        { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
        NOW,
      ),
    ).toBe("duplicate");
    warn.mockRestore();
  });

  it("占位写本身抛错也 fail-open（不向上抛，升级主流程继续）", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const h = makeHarness({ failClaim: true });

    const outcome = await h.service.notifyEscalation(
      { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
      NOW,
    );

    expect(outcome).toBe("failed");
    expect(h.notifications.sendAll).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("命中静默规则：不发也不占位（静默解除后仍可发）", async () => {
    const h = makeHarness();
    h.notifications.isSilenced.mockReturnValueOnce(true);

    expect(
      await h.service.notifyEscalation(
        { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
        NOW,
      ),
    ).toBe("silenced");
    expect(h.notifications.sendAll).not.toHaveBeenCalled();
    expect(h.claims).toHaveLength(0);

    expect(
      await h.service.notifyEscalation(
        { nodeRunId: NODE_RUN, runId: RUN, attempt: 1 },
        NOW,
      ),
    ).toBe("sent");
    expect(h.notifications.sendAll).toHaveBeenCalledTimes(1);
  });

  it("待处置视图查询失败 ⇒ 降级为「本次这一条」仍然发（宁可少说数目，不漏升级）", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const h = makeHarness({ failPendingView: true });

    const outcome = await h.service.notifyEscalation(
      {
        nodeRunId: NODE_RUN,
        runId: RUN,
        attempt: 1,
        slaAt: NOW,
        breachedAt: NOW,
      },
      NOW,
    );

    expect(outcome).toBe("sent");
    const payload = h.notifications.sendAll.mock.calls[0]?.[0] as {
      vars: Record<string, unknown>;
    };
    expect(payload.vars.pendingCount).toBe(1);
    expect(payload.vars.oldestNodeRunId).toBe(NODE_RUN);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("pending facts unavailable"),
    );
    warn.mockRestore();
  });

  it("非法入参（无主键 / attempt 非正数）⇒ skipped，不发不占位", async () => {
    const h = makeHarness();
    expect(
      await h.service.notifyEscalation(
        { nodeRunId: "", runId: RUN, attempt: 1 },
        NOW,
      ),
    ).toBe("skipped");
    expect(
      await h.service.notifyEscalation(
        { nodeRunId: NODE_RUN, runId: RUN, attempt: 0 },
        NOW,
      ),
    ).toBe("skipped");
    expect(h.notifications.sendAll).not.toHaveBeenCalled();
    expect(h.claims).toHaveLength(0);
  });
});

/* ─────────────────────── 调用点接线（SLA sweep → 通知） ─────────────────────── */

describe("OrchestrationNodeReconcilerService.sweepSlaBreaches → 通知接线", () => {
  const NOW = new Date("2026-12-15T01:00:00.000Z");
  const norm = (sql: string) => String(sql).replace(/\s+/g, " ").trim();

  function makeReconcilerHarness(queryImpl?: jest.Mock) {
    const nodes: FakeNodeRow[] = [
      nodeRowOf({
        state: "running",
        slaAt: new Date("2026-12-15T00:30:00.000Z"),
        result: null,
      }),
    ];
    const defaults = jest.fn(
      async (sql: string, params: unknown[] = []): Promise<unknown> => {
        const w = norm(sql);
        if (w.includes('JOIN "agent_run"')) return [];
        if (w === norm(SELECT_SLA_BREACHED_NODES_SQL)) {
          return nodes
            .filter((n) => n.state === "running" && n.slaAt !== null)
            .map((n) => ({
              nodeRunId: n.id,
              runId: n.runId,
              attempt: n.attempt,
              slaAt: n.slaAt,
              traceId: "trace-sla",
            }));
        }
        if (w === norm(ESCALATE_SLA_BREACH_SQL)) {
          const row = nodes.find((n) => n.id === String(params[0]));
          if (!row || row.state !== "running") return [];
          row.state = "escalated";
          return [{ id: row.id, slaAt: row.slaAt, attempt: row.attempt }];
        }
        if (w.includes('INSERT INTO "orchestration_trace_span"')) return [];
        throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 140)}`);
      },
    );
    const query = queryImpl ?? defaults;
    const dataSource = {
      query,
      transaction: jest.fn(
        async (work: (m: { query: jest.Mock }) => Promise<unknown>) =>
          work({ query }),
      ),
    };
    const notifier = { notifyEscalation: jest.fn(async () => "sent" as const) };
    const build = (n: typeof notifier | null) =>
      new OrchestrationNodeReconcilerService(
        dataSource as never,
        { reconcile: jest.fn(), failTransport: jest.fn() } as never,
        { renew: jest.fn(), acquire: jest.fn(), release: jest.fn() } as never,
        null,
        null,
        n as never,
      );
    return { build, nodes, notifier };
  }

  it("真的升级成功才通知：一次升级一条通知，带 node_run/attempt 与违约时刻", async () => {
    const h = makeReconcilerHarness();
    const result = await h.build(h.notifier).sweepSlaBreaches(NOW);

    expect(result.escalated).toEqual([
      { nodeRunId: NODE_RUN, spanId: slaBreachSpanId(NODE_RUN) },
    ]);
    expect(h.notifier.notifyEscalation).toHaveBeenCalledTimes(1);
    expect(h.notifier.notifyEscalation).toHaveBeenCalledWith({
      nodeRunId: NODE_RUN,
      runId: RUN,
      attempt: 1,
      slaAt: "2026-12-15T00:30:00.000Z",
      breachedAt: NOW,
    });
  });

  it("并发输家（条件写 0 行）不通知", async () => {
    const h = makeReconcilerHarness(
      jest.fn(async (sql: string): Promise<unknown> => {
        const w = norm(sql);
        if (w.includes('JOIN "agent_run"')) return [];
        if (w === norm(SELECT_SLA_BREACHED_NODES_SQL)) {
          return [
            {
              nodeRunId: NODE_RUN,
              runId: RUN,
              attempt: 1,
              slaAt: new Date("2026-12-15T00:30:00.000Z"),
              traceId: "trace-sla",
            },
          ];
        }
        // 条件写 0 行 = 另一轮已经升级（正常让位）
        if (w === norm(ESCALATE_SLA_BREACH_SQL)) return [];
        return [];
      }),
    );

    const result = await h.build(h.notifier).sweepSlaBreaches(NOW);
    expect(result.skipped).toBe(1);
    expect(h.notifier.notifyEscalation).not.toHaveBeenCalled();
  });

  it("通知服务缺席（手工装配）时升级照旧成功：只有通知这一步消失", async () => {
    const h = makeReconcilerHarness();
    const result = await h.build(null).sweepSlaBreaches(NOW);
    expect(result.escalated).toHaveLength(1);
    expect(h.nodes[0].state).toBe("escalated");
    expect(h.notifier.notifyEscalation).not.toHaveBeenCalled();
  });
});
