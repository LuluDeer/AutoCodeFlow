import { BUDGET_UNAVAILABLE_REASONS } from "../dispatch/budget-unavailable.util";
import { NODE_TERMINAL_STATES } from "../intervention/intervention-branch.util";
import { deriveRunWaitingOn, RUN_TERMINAL_STATES } from "../run-state.util";
import { SELECT_SLA_BREACHED_NODES_SQL } from "../transport/sla-scan.util";
import { loadRunWaitingFacts } from "../waiting-on-facts.util";
import {
  deriveWaitingNodes,
  deriveWaitingOn,
  readBudgetWaitFact,
  selectRunWaitingOn,
  toSessionWaitingKind,
  WAITING_ON_KINDS,
  type WaitingNode,
  type WaitingNodeSource,
} from "../waiting-on.util";

/**
 * P1-4 · 等人可查询：纯派生（waiting-on.util / facts / run 级聚合）的回归网。
 * 级别：单测（内存替身，无 PG / 无真实 Nest 装配）。
 */

const NOW = new Date("2026-12-26T08:00:00.000Z");
const T0 = new Date("2026-12-26T07:30:00.000Z");
const FUTURE = new Date("2026-12-26T08:30:00.000Z");
const PAST = new Date("2026-12-26T07:59:59.999Z");

function cp(
  kind: string,
  cursor: unknown,
  createdAt: Date | null = T0,
): {
  kind: string;
  cursor: unknown;
  createdAt: Date | null;
} {
  return { kind, cursor, createdAt };
}

function node(
  nodeRunId: string,
  overrides: Partial<WaitingNodeSource> = {},
): WaitingNodeSource {
  return {
    nodeRunId,
    nodeId: "node-" + nodeRunId,
    nodeState: "running",
    ...overrides,
  };
}

describe("WAITING_ON_KINDS 闭集", () => {
  it("恰为任务书的五种非 null 类型（null 由 deriveWaitingOn 返回 null 表达）", () => {
    expect(WAITING_ON_KINDS).toEqual([
      "approval",
      "human_decision",
      "slave_node",
      "budget",
      "sla",
    ]);
  });

  it("没有把 escalated 塞进任何终态集合（sweep / 预算回收语义不动）", () => {
    expect(NODE_TERMINAL_STATES).not.toContain("escalated");
    expect(NODE_TERMINAL_STATES).toEqual([
      "succeeded",
      "failed",
      "cancelled",
      "taken_over",
    ]);
    expect(RUN_TERMINAL_STATES).not.toContain("escalated" as never);
    expect(RUN_TERMINAL_STATES).toEqual(["succeeded", "failed", "cancelled"]);
  });
});

describe("toSessionWaitingKind · 与会话侧 waitingKind 的收敛契约", () => {
  it("approval → approval；其余四类与 null/undefined → other（会话侧只有 approval/auto_resume/other）", () => {
    expect(toSessionWaitingKind("approval")).toBe("approval");
    for (const kind of [
      "human_decision",
      "slave_node",
      "budget",
      "sla",
    ] as const) {
      expect(toSessionWaitingKind(kind)).toBe("other");
    }
    expect(toSessionWaitingKind(null)).toBe("other");
    expect(toSessionWaitingKind(undefined)).toBe("other");
  });

  it("编排侧 5 个非 null 值全部能收敛回会话侧三值集合，且永不产出 auto_resume", () => {
    const session = new Set(["approval", "auto_resume", "other"]);
    for (const kind of WAITING_ON_KINDS) {
      const mapped = toSessionWaitingKind(kind);
      expect(session.has(mapped)).toBe(true);
      expect(mapped).not.toBe("auto_resume");
    }
  });
});

describe("deriveWaitingOn · 终态与未识别状态", () => {
  it.each(["succeeded", "failed", "cancelled", "taken_over"])(
    "终态 %s 即使带着 await_approval / 过期 slaAt / 预算标记也返回 null",
    (nodeState) => {
      expect(
        deriveWaitingOn({
          nodeState,
          checkpoint: cp("await_approval", {
            approvalKey: "approval-1",
          }),
          result: {
            dispatch: {
              budget: { reason: BUDGET_UNAVAILABLE_REASONS.exhausted },
            },
          },
          slaAt: PAST,
          now: NOW,
        }),
      ).toBeNull();
    },
  );

  it.each([undefined, null, "", "pending", "unknown_state"])(
    "未知/缺失节点状态 %p 不编造等待 ⇒ null",
    (nodeState) => {
      expect(
        deriveWaitingOn({
          nodeState,
          checkpoint: cp("await_approval", { approvalKey: "approval-1" }),
          slaAt: PAST,
          now: NOW,
        }),
      ).toBeNull();
    },
  );

  it("escalated 不是终态：读面给 human_decision，run 仍可被等待摘要解释", () => {
    const got = deriveWaitingOn({
      nodeState: "escalated",
      slaAt: PAST,
      now: NOW,
    });
    expect(got).toMatchObject({
      waitingOnKind: "human_decision",
      overdue: true,
    });
  });

  it("created / queued（无预算推迟）是正常排队，不声称在等", () => {
    expect(deriveWaitingOn({ nodeState: "created", now: NOW })).toBeNull();
    expect(deriveWaitingOn({ nodeState: "queued", now: NOW })).toBeNull();
  });
});

describe("deriveWaitingOn · 六种 waitingOnKind", () => {
  it("approval：running + await_approval 检查点（agent / 审批闸门）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("await_approval", {
          approvalKey: "approval-1",
          waitingFor: "等待审批 approval-1",
        }),
        slaAt: FUTURE,
        now: NOW,
      }),
    ).toEqual({
      waitingOnKind: "approval",
      since: T0,
      slaAt: FUTURE,
      overdue: false,
    });

    // human_approval 闸门的 cursor：approvalKey=gate:human_approval:... + decisionId
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("await_approval", {
          approvalKey: "gate:human_approval:n1:1",
          decisionId: "decision-1",
        }),
        now: NOW,
      }),
    ).toMatchObject({ waitingOnKind: "approval", since: T0 });
  });

  it("human_decision：escalated（SLA sweep 写入 result.slaBreachedAt）", () => {
    const breachedAt = new Date("2026-12-26T07:40:00.000Z");
    const got = deriveWaitingOn({
      nodeState: "escalated",
      result: { slaBreachedAt: breachedAt.toISOString() },
      slaAt: PAST,
      now: NOW,
    });
    expect(got).toEqual({
      waitingOnKind: "human_decision",
      since: breachedAt,
      slaAt: PAST,
      overdue: true,
    });
  });

  it("human_decision：escalated 且等待检查点仍在 ⇒ since 取等待检查点起点", () => {
    const got = deriveWaitingOn({
      nodeState: "escalated",
      checkpoint: cp("await_approval", {
        approvalKey: "gate:human_approval:n1:1",
        decisionId: "decision-1",
      }),
      result: { slaBreachedAt: "2026-12-26T07:55:00.000Z" },
      slaAt: PAST,
      now: NOW,
    });
    expect(got).toMatchObject({ waitingOnKind: "human_decision", since: T0 });
  });

  it("human_decision：blocked（人工 pause）且 since 取 pause 干预的 createdAt", () => {
    const pauseAt = new Date("2026-12-26T07:45:00.000Z");
    const got = deriveWaitingOn({
      nodeState: "blocked",
      intervention: { action: "pause", createdAt: pauseAt },
      slaAt: FUTURE,
      now: NOW,
    });
    expect(got).toEqual({
      waitingOnKind: "human_decision",
      since: pauseAt,
      slaAt: FUTURE,
      overdue: false,
    });
  });

  it("human_decision：merge 的 await_approval 检查点（mergeDecisionId / policy）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("await_approval", {
          mergeDecisionId: "merge-1",
          policy: "brain",
          outcome: "needs_human",
        }),
        now: NOW,
      }),
    ).toMatchObject({ waitingOnKind: "human_decision", since: T0 });
  });

  it("slave_node：wait_event 闸门的 await_approval（cursor.eventKey）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("await_approval", {
          approvalKey: "gate:wait_event:n1:1",
          eventKey: "ci.build.finished",
        }),
        now: NOW,
      }),
    ).toMatchObject({ waitingOnKind: "slave_node", since: T0 });
  });

  it("slave_node：merge_decision 停在 proposed（等分支从节点）", () => {
    const mergeAt = new Date("2026-12-26T07:35:00.000Z");
    expect(
      deriveWaitingOn({
        nodeState: "running",
        merge: { status: "proposed", createdAt: mergeAt },
        now: NOW,
      }),
    ).toEqual({
      waitingOnKind: "slave_node",
      since: mergeAt,
      slaAt: null,
      overdue: false,
    });
  });

  it.each(["pending", "waiting"])(
    "slave_node：script/sop 的 taskState=%s（等执行器节点/互斥槽）",
    (taskState) => {
      expect(
        deriveWaitingOn({ nodeState: "running", taskState, now: NOW }),
      ).toEqual({
        waitingOnKind: "slave_node",
        since: null,
        slaAt: null,
        overdue: false,
      });
    },
  );

  it("taskState=running 且没有其他事实 ⇒ 不在等（不误报 slave_node）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        taskState: "running",
        slaAt: FUTURE,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("budget：queued 的 budget_reservation_pending 推迟标记", () => {
    const deferredSince = new Date("2026-12-26T07:50:00.000Z");
    const got = deriveWaitingOn({
      nodeState: "queued",
      result: {
        dispatch: {
          budget: {
            reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
            deferredSince: deferredSince.toISOString(),
            deferCount: 2,
          },
        },
      },
      now: NOW,
    });
    expect(got).toEqual({
      waitingOnKind: "budget",
      since: deferredSince,
      slaAt: null,
      overdue: false,
    });
  });

  it("budget：blocked（预算耗尽）且 since 取 blockedAt", () => {
    const blockedAt = new Date("2026-12-26T07:55:00.000Z");
    const got = deriveWaitingOn({
      nodeState: "blocked",
      result: {
        dispatch: {
          budget: {
            reason: BUDGET_UNAVAILABLE_REASONS.exhausted,
            blockedAt: blockedAt.toISOString(),
          },
        },
      },
      slaAt: FUTURE,
      now: NOW,
    });
    expect(got).toEqual({
      waitingOnKind: "budget",
      since: blockedAt,
      slaAt: FUTURE,
      overdue: false,
    });
  });

  it("budget：resume 后 queued 上残留的旧预算终态 result 不得误报（不清理 result 的边界）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "queued",
        result: {
          dispatch: {
            budget: {
              reason: BUDGET_UNAVAILABLE_REASONS.exhausted,
              blockedAt: "2026-12-26T07:55:00.000Z",
            },
          },
        },
        now: NOW,
      }),
    ).toBeNull();
  });

  it("budget：人工 pause 一个曾推迟过预算的节点，旧 pending 标记不得把 pause 误报成等预算", () => {
    const got = deriveWaitingOn({
      nodeState: "blocked",
      result: {
        dispatch: {
          budget: {
            reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
            deferredSince: T0.toISOString(),
            deferCount: 1,
          },
        },
      },
      intervention: { action: "pause", createdAt: T0 },
      slaAt: FUTURE,
      now: NOW,
    });
    expect(got).toEqual({
      waitingOnKind: "human_decision",
      since: T0,
      slaAt: FUTURE,
      overdue: false,
    });
  });

  it("sla：running 且 sla_at 已过、无更具体事实 ⇒ 等 SLA sweep 升级", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        slaAt: PAST,
        now: NOW,
      }),
    ).toEqual({
      waitingOnKind: "sla",
      since: PAST,
      slaAt: PAST,
      overdue: true,
    });
  });

  it("null：running + 未来 sla_at + 无等待事实（在跑，不在等）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        slaAt: FUTURE,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("null：最新检查点不是 await_approval（放行后的历史等待检查点不算）", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("before_tool", { approvalKey: "approval-1" }),
        slaAt: FUTURE,
        now: NOW,
      }),
    ).toBeNull();
  });
});

describe("deriveWaitingOn · overdue 边界（与 sweep 的 sla_at < now 同边界）", () => {
  const approval = cp("await_approval", { approvalKey: "approval-1" });

  it("slaAt 缺失 ⇒ overdue=false、slaAt=null，仍可判 waitingOnKind", () => {
    const got = deriveWaitingOn({
      nodeState: "running",
      checkpoint: approval,
      slaAt: null,
      now: NOW,
    });
    expect(got).toEqual({
      waitingOnKind: "approval",
      since: T0,
      slaAt: null,
      overdue: false,
    });
  });

  it("刚好相等 ⇒ overdue=false（还没到升级点；sweep 也不会命中）", () => {
    const got = deriveWaitingOn({
      nodeState: "running",
      checkpoint: approval,
      slaAt: new Date(NOW.getTime()),
      now: NOW,
    });
    expect(got).toMatchObject({ waitingOnKind: "approval", overdue: false });
  });

  it("已过 1ms ⇒ overdue=true", () => {
    const got = deriveWaitingOn({
      nodeState: "running",
      checkpoint: approval,
      slaAt: PAST,
      now: NOW,
    });
    expect(got).toMatchObject({
      waitingOnKind: "approval",
      slaAt: PAST,
      overdue: true,
    });
  });

  it("sweep 的候选谓词确实是 sla_at < now（边界同向的同仓证据）", () => {
    expect(SELECT_SLA_BREACHED_NODES_SQL).toContain('"sla_at" IS NOT NULL');
    expect(SELECT_SLA_BREACHED_NODES_SQL).toMatch(
      /"sla_at" < \$1::timestamptz/,
    );
  });

  it("预期 ISO 字符串 / 毫秒时间戳入参都能规整成 Date；非法值不猜", () => {
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("await_approval", { approvalKey: "approval-1" }),
        slaAt: NOW.toISOString(),
        now: NOW.getTime(),
      })?.overdue,
    ).toBe(false);
    expect(
      deriveWaitingOn({
        nodeState: "running",
        checkpoint: cp("await_approval", { approvalKey: "approval-1" }),
        slaAt: "not-a-date",
        now: NOW,
      }),
    ).toMatchObject({ slaAt: null, overdue: false });
  });
});

describe("预算事实读取 readBudgetWaitFact", () => {
  it.each([
    null,
    undefined,
    "x",
    [],
    {},
    { dispatch: null },
    { dispatch: { budget: {} } },
  ])("非法/空形状 %p ⇒ null", (result) => {
    expect(readBudgetWaitFact(result)).toBeNull();
  });

  it("解析 reason / deferredSince / blockedAt（能读 Date 与 ISO 串）", () => {
    expect(
      readBudgetWaitFact({
        dispatch: {
          budget: {
            reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
            deferredSince: T0,
            blockedAt: T0.toISOString(),
          },
        },
      }),
    ).toEqual({
      reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
      deferredSince: T0,
      blockedAt: T0,
    });
  });
});

describe("deriveWaitingNodes · 批量过滤并保留身份", () => {
  it("只保留 waitingOnKind 非 null 的节点，顺序沿用入参，并带 nodeRunId / nodeId", () => {
    const nodes: WaitingNodeSource[] = [
      node("n-done", { nodeState: "succeeded" }),
      node("n-approval", {
        checkpoint: cp("await_approval", { approvalKey: "approval-1" }),
        slaAt: FUTURE,
      }),
      node("n-queue", { nodeState: "queued" }),
      node("n-escalated", { nodeState: "escalated", slaAt: PAST }),
      node("n-overdue", { slaAt: PAST }),
    ];
    const got = deriveWaitingNodes(nodes, NOW);
    expect(got.map((item) => item.nodeRunId)).toEqual([
      "n-approval",
      "n-escalated",
      "n-overdue",
    ]);
    expect(got[0]).toEqual({
      nodeRunId: "n-approval",
      nodeId: "node-n-approval",
      waitingOnKind: "approval",
      since: T0,
      slaAt: FUTURE,
      overdue: false,
    });
    expect(got[1]).toMatchObject({
      nodeId: "node-n-escalated",
      waitingOnKind: "human_decision",
      overdue: true,
    });
    expect(got[2]).toMatchObject({ waitingOnKind: "sla", overdue: true });
  });

  it("没有等待节点 ⇒ []", () => {
    expect(
      deriveWaitingNodes(
        [
          node("n1", { nodeState: "succeeded" }),
          node("n2", { nodeState: "running", slaAt: FUTURE }),
          node("n3", { nodeState: "queued" }),
        ],
        NOW,
      ),
    ).toEqual([]);
  });
});

describe("run 级聚合 deriveRunWaitingOn", () => {
  const waiting: WaitingNode[] = deriveWaitingNodes(
    [
      node("n-approval", {
        checkpoint: cp("await_approval", { approvalKey: "approval-1" }),
        slaAt: FUTURE,
      }),
      node("n-escalated", { nodeState: "escalated", slaAt: PAST }),
    ],
    NOW,
  );

  it("无等待节点 ⇒ null", () => {
    expect(deriveRunWaitingOn("running", [])).toBeNull();
    expect(deriveRunWaitingOn("created", [])).toBeNull();
  });

  it("有等待节点 ⇒ 主等待节点摘要 + waitingNodeCount（run 不再是「running 且无说明」）", () => {
    const on = deriveRunWaitingOn("running", waiting);
    expect(on).toMatchObject({
      nodeRunId: "n-escalated",
      nodeId: "node-n-escalated",
      waitingOnKind: "human_decision",
      overdue: true,
      waitingNodeCount: 2,
    });
    expect(on).not.toBeNull();
  });

  it("run 已终态 ⇒ null（终态 run 没有「在等」的语义）", () => {
    for (const state of ["succeeded", "failed", "cancelled"] as const) {
      expect(deriveRunWaitingOn(state, waiting)).toBeNull();
    }
  });

  it("run 非终态（created / running / paused / blocked）都能给出等待摘要", () => {
    for (const state of ["created", "running", "paused", "blocked"] as const) {
      expect(deriveRunWaitingOn(state, waiting)).not.toBeNull();
    }
  });

  it("选择顺序：overdue 优先 → since 较早优先 → kind 固定次序 → nodeRunId 字典序", () => {
    const base = {
      since: null,
      slaAt: null,
      overdue: false,
    };
    const nodes: WaitingNode[] = [
      {
        ...base,
        nodeRunId: "b",
        nodeId: "nb",
        waitingOnKind: "approval",
      },
      {
        ...base,
        nodeRunId: "a",
        nodeId: "na",
        waitingOnKind: "slave_node",
      },
      {
        ...base,
        nodeRunId: "c",
        nodeId: "nc",
        waitingOnKind: "budget",
        since: new Date("2026-12-26T07:00:00.000Z"),
      },
      {
        ...base,
        nodeRunId: "d",
        nodeId: "nd",
        waitingOnKind: "sla",
        overdue: true,
      },
    ];
    expect(selectRunWaitingOn(nodes)?.nodeRunId).toBe("d");
    // 去掉 overdue 的，since 较早的 c 优先（null 排后）
    expect(selectRunWaitingOn(nodes.slice(0, 3))?.nodeRunId).toBe("c");
    // 同 since=null 时：kind 次序 human_decision > approval > budget > slave_node > sla
    const tie: WaitingNode[] = [
      { ...base, nodeRunId: "x1", nodeId: "n1", waitingOnKind: "sla" },
      { ...base, nodeRunId: "x2", nodeId: "n2", waitingOnKind: "approval" },
    ];
    expect(selectRunWaitingOn(tie)?.nodeRunId).toBe("x2");
    // 完全并列时 nodeRunId 字典序
    const tie2: WaitingNode[] = [
      { ...base, nodeRunId: "z", nodeId: "n1", waitingOnKind: "approval" },
      { ...base, nodeRunId: "a", nodeId: "n2", waitingOnKind: "approval" },
    ];
    expect(selectRunWaitingOn(tie2)?.nodeRunId).toBe("a");
  });
});

describe("waiting-on-facts.util · 只读取数（仓储）", () => {
  const NODES = [
    { nodeRunId: "n1", attempt: 1 },
    { nodeRunId: "n2", attempt: 1 },
    { nodeRunId: "n3", attempt: 1 },
  ];

  function repo(rows: any[]) {
    return { find: jest.fn(async (_options?: any) => rows) };
  }

  it("一次取齐检查点 / 干预 / merge 三类事实，按 nodeRunId 归并（只调 find，无写入面）", async () => {
    const checkpoints = repo([
      {
        nodeRunId: "n1",
        attempt: 1,
        kind: "await_approval",
        seq: 3,
        cursor: { approvalKey: "approval-1" },
        createdAt: T0,
      },
      {
        nodeRunId: "n1",
        attempt: 1,
        kind: "await_approval",
        seq: 1,
        cursor: { approvalKey: "older" },
        createdAt: T0,
      },
    ]);
    const interventions = repo([
      {
        nodeRunId: "n2",
        action: "resume",
        afterState: "queued",
        createdAt: new Date("2026-12-26T07:40:00.000Z"),
      },
      {
        nodeRunId: "n2",
        action: "pause",
        afterState: "blocked",
        createdAt: T0,
      },
      {
        nodeRunId: null,
        action: "pause",
        afterState: "blocked",
        createdAt: T0,
      },
    ]);
    const merges = repo([
      { nodeRunId: "n3", status: "proposed", createdAt: T0 },
    ]);

    const facts = await loadRunWaitingFacts(
      { checkpoints, interventions, merges },
      "run-1",
      NODES,
    );
    expect(checkpoints.find).toHaveBeenCalledTimes(1);
    expect(interventions.find).toHaveBeenCalledTimes(1);
    expect(merges.find).toHaveBeenCalledTimes(1);
    const cpOptions = checkpoints.find.mock.calls[0][0];
    expect(cpOptions.order).toEqual({ seq: "DESC" });
    expect(cpOptions.select).toMatchObject({
      nodeRunId: true,
      attempt: true,
      kind: true,
      seq: true,
      cursor: true,
      createdAt: true,
    });
    expect(facts.get("n1")?.checkpoint).toMatchObject({
      kind: "await_approval",
      seq: 3,
      cursor: { approvalKey: "approval-1" },
      createdAt: T0,
    });
    // 干预按 created_at DESC 取第一条（较新的 resume），不是更早的 pause
    expect(facts.get("n2")?.intervention).toMatchObject({
      action: "resume",
      afterState: "queued",
    });
    expect(facts.get("n3")?.merge).toMatchObject({
      status: "proposed",
      createdAt: T0,
    });
    expect(facts.get("n2")?.checkpoint).toBeNull();
  });

  it("检查点只认节点当前 attempt：旧 attempt 的 await_approval 不得被当成仍在等", async () => {
    const checkpoints = repo([
      {
        nodeRunId: "n1",
        attempt: 1,
        kind: "await_approval",
        seq: 9,
        cursor: {},
        createdAt: T0,
      },
      {
        nodeRunId: "n1",
        attempt: 2,
        kind: "before_tool",
        seq: 2,
        cursor: {},
        createdAt: T0,
      },
    ]);
    const facts = await loadRunWaitingFacts({ checkpoints }, "run-1", [
      { nodeRunId: "n1", attempt: 2 },
    ]);
    expect(facts.get("n1")?.checkpoint).toMatchObject({
      kind: "before_tool",
      seq: 2,
    });
  });

  it("空节点列表不发任何查询", async () => {
    const checkpoints = repo([]);
    const facts = await loadRunWaitingFacts({ checkpoints }, "run-1", []);
    expect(checkpoints.find).not.toHaveBeenCalled();
    expect(facts.size).toBe(0);
  });

  it("仓储缺席 ⇒ 对应事实为空且不抛错；部分缺席时其余仍可读", async () => {
    expect((await loadRunWaitingFacts({}, "run-1", NODES)).size).toBe(0);
    const checkpoints = repo([
      {
        nodeRunId: "n1",
        attempt: 1,
        kind: "await_approval",
        seq: 3,
        cursor: {},
        createdAt: T0,
      },
    ]);
    const facts = await loadRunWaitingFacts(
      { checkpoints, interventions: null, merges: null },
      "run-1",
      NODES,
    );
    expect(facts.get("n1")?.checkpoint).toMatchObject({
      kind: "await_approval",
    });
    expect(facts.get("n1")?.intervention).toBeNull();
    expect(facts.get("n1")?.merge).toBeNull();
  });
});
