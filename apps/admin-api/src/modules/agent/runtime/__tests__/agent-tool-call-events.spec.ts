/**
 * W40-1（r76 X-22）：`agent_tool_call_events` 的写入/读面单测（内存替身级）。
 *
 * ## 这一层的替身**必须保真**的三件事（ADR-027 纪律）
 * ① 事件写入是**一条** `INSERT ... SELECT COALESCE(MAX(seq),0)+1`：替身按
 *    「同一 tool_call 的 MAX+1」计算结果，因此「序号的分配口径」在测试里是**可断言**
 *    的，而不是被 mock 成正整数就完事；
 * ② 定位条件（`atc."id"` / `atc."sessionId"+"toolCallId"` / `atc."approvalId"+"status"`）
 *    与生产 SQL 的三种 WHERE 一一对应：替身按 SQL 文本里的谓词选行，所以「写错了
 *    定位键」会让用例红（这正是最容易写错的地方）；
 * ③ `agent_tool_calls.update()` / `save()` 会真的改台账行状态 ⇒ `settle` 的
 *    「同一审批键 + 现在是这个终态」这条钉子才被测到。
 *
 * ## 这一层**证明不了**什么（如实）
 * · 没在真 PG 上跑过：`INSERT ... SELECT` 与 `(tool_call_id, seq)` 唯一索引的真实
 *   行为、23505 的真实错误形状、CASCADE 删除都只到「SQL 文本与参数」这一级；
 * · `occurred_at` 的时区/精度、jsonb 往返都未验证。
 */
import { AppError } from "../../../../common/errors/app-error";
import { UserRole } from "../../../users/entities/user.entity";
import { recordToolCallTransition } from "../agent-tool-call-events";
import { AgentSessionService } from "../agent-session.service";
import {
  AGENT_TOOL_CALL_TIMELINE_PAGE_MAX,
  AgentToolCallTimelineService,
} from "../agent-tool-call-timeline.service";

/** 台账行（替身里的 `agent_tool_calls`）。 */
interface LedgerRow {
  id: string;
  sessionId: string;
  toolCallId: string | null;
  approvalId: string | null;
  status: string;
}

/** 事件行（替身里的 `agent_tool_call_events`）。 */
interface EventRow {
  toolCallId: string;
  seq: number;
  fromStatus: string | null;
  toStatus: string;
  occurredAt: Date;
  detail: Record<string, unknown> | null;
}

/** TypeORM 链式桩（会话用量自增那条 UPDATE 用）。 */
function qbChain() {
  const qb: Record<string, jest.Mock> = {};
  for (const m of ["update", "set", "where", "andWhere"]) {
    qb[m] = jest.fn().mockReturnThis();
  }
  qb.execute = jest.fn(async () => ({ affected: 1 }));
  return qb;
}

/**
 * 事件表的**保真替身**：按生产 SQL 的三种 WHERE 选行，并按 `MAX(seq)+1` 分配。
 */
function eventsTable(ledger: LedgerRow[]) {
  const rows: EventRow[] = [];
  /** 让用例注入「第 N 次抛错」。 */
  const failures: Array<unknown> = [];
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    const next = failures.shift();
    if (next !== undefined) throw next;
    if (!sql.includes('INSERT INTO "agent_tool_call_events"')) return [];
    const [fromStatus, toStatus, occurredAt, detailJson, a, b] = params as [
      string | null,
      string,
      Date,
      string | null,
      string,
      string,
    ];
    let matched: LedgerRow[];
    if (sql.includes('atc."approvalId" =')) {
      matched = ledger.filter((r) => r.approvalId === a && r.status === b);
    } else if (sql.includes('atc."sessionId" =')) {
      matched = ledger.filter((r) => r.sessionId === a && r.toolCallId === b);
    } else {
      matched = ledger.filter((r) => r.id === a);
    }
    return matched.map((row) => {
      const max = rows
        .filter((r) => r.toolCallId === row.id)
        .reduce((m, r) => Math.max(m, r.seq), 0);
      const seq = max + 1;
      rows.push({
        toolCallId: row.id,
        seq,
        fromStatus,
        toStatus,
        occurredAt,
        detail: detailJson === null ? null : JSON.parse(detailJson),
      });
      return { seq };
    });
  });
  return { rows, query, failures };
}

/** `AgentSessionService` 的最小装配（只覆盖工具台账三条写路径）。 */
function harness(seed: LedgerRow[] = []) {
  const ledger: LedgerRow[] = [...seed];
  const events = eventsTable(ledger);
  const sessionQb = qbChain();
  const sessions = {
    createQueryBuilder: jest.fn(() => sessionQb),
    // 会话级 `agent_events`（S7-G1）与本次改动无关：一律当「未接线」处理 ⇒
    // `tryAppendEvent` 走 fail-open 分支，本 spec 只断言工具事件表。
    manager: {
      query: jest.fn(async () => []),
      transaction: jest.fn(async () => {
        throw new Error("agent_events 未接线（本 spec 不覆盖会话级事件）");
      }),
    },
  };
  const toolCalls = {
    create: jest.fn((v: Partial<LedgerRow>) => ({ id: "tc-1", ...v })),
    save: jest.fn(async (row: LedgerRow) => {
      ledger.push({ ...row });
      return row;
    }),
    update: jest.fn(
      async (where: Partial<LedgerRow>, patch: Partial<LedgerRow>) => {
        const hit = ledger.filter((r) =>
          Object.entries(where).every(
            ([k, v]) => r[k as keyof LedgerRow] === v,
          ),
        );
        for (const r of hit) Object.assign(r, patch);
        return { affected: hit.length };
      },
    ),
    manager: { query: events.query },
  };
  const svc = new AgentSessionService(
    sessions as never,
    {} as never,
    toolCalls as never,
    { resolveBudget: jest.fn(() => ({})) } as never,
    { sessionFinished: jest.fn(async () => undefined) } as never,
  );
  return { svc, ledger, events, toolCalls, sessions };
}

describe("W40-1 · 每次状态迁移各插一行（append-only）", () => {
  it("recordToolCall：首次插入也落一行事件（from=NULL，单条 INSERT…SELECT 分配 seq）", async () => {
    const h = harness();
    await h.svc.recordToolCall({
      sessionId: "s-1",
      toolCallId: "call-a",
      toolName: "get_task",
      tier: "read",
      status: "in_flight",
      approvalId: "apr-1",
    } as never);

    expect(h.events.rows).toHaveLength(1);
    expect(h.events.rows[0]).toMatchObject({
      toolCallId: "tc-1",
      seq: 1,
      fromStatus: null,
      toStatus: "in_flight",
    });
    // 序号只能由 DB 侧一条语句算出来（不是应用层先读 MAX 再 INSERT）。
    const sql = String(h.events.query.mock.calls[0][0]);
    expect(
      sql.trimStart().startsWith('INSERT INTO "agent_tool_call_events"'),
    ).toBe(true);
    expect(sql).toContain('COALESCE((SELECT MAX(e."seq")');
  });

  it("updateToolCallByToolCallId：两次迁移 ⇒ seq 1、2 递增，且在真 PG 上不会撞唯一索引", async () => {
    const h = harness([
      {
        id: "tc-1",
        sessionId: "s-1",
        toolCallId: "call-a",
        approvalId: null,
        status: "in_flight",
      },
    ]);
    await h.svc.updateToolCallByToolCallId("s-1", "call-a", {
      toolName: "get_task",
      tier: "read",
      status: "ok",
      expectedStatus: "in_flight",
    } as never);
    await h.svc.updateToolCallByToolCallId("s-1", "call-a", {
      toolName: "get_task",
      tier: "read",
      status: "error",
      errorMessage: "boom",
    } as never);

    expect(h.events.rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(h.events.rows.map((r) => [r.fromStatus, r.toStatus])).toEqual([
      ["in_flight", "ok"],
      // 未声明期望状态 ⇒ from 无从得知，落 NULL（不猜）
      [null, "error"],
    ]);
    expect(h.ledger[0].status).toBe("error");
  });

  it("settleToolCallByApprovalId：条件写命中才落行（from=awaiting_approval）；命中 0 行不落", async () => {
    const h = harness([
      {
        id: "tc-1",
        sessionId: "s-1",
        toolCallId: "call-a",
        approvalId: "apr-1",
        status: "awaiting_approval",
      },
    ]);
    const first = await h.svc.settleToolCallByApprovalId(
      "apr-1",
      "denied",
      "人工拒绝",
    );
    expect(first).toBe(1);
    expect(h.events.rows).toHaveLength(1);
    expect(h.events.rows[0]).toMatchObject({
      fromStatus: "awaiting_approval",
      toStatus: "denied",
      seq: 1,
    });

    // 幂等重放：行已不在 awaiting_approval ⇒ 0 行命中 ⇒ **不得**补一条假迁移。
    const second = await h.svc.settleToolCallByApprovalId(
      "apr-1",
      "denied",
      "人工拒绝",
    );
    expect(second).toBe(0);
    expect(h.events.rows).toHaveLength(1);
  });
});

describe("W40-1 · 写事件失败只 warn（fail-open）", () => {
  it("事件写入抛错 ⇒ 状态更新照旧生效、方法照旧返回 true", async () => {
    const h = harness([
      {
        id: "tc-1",
        sessionId: "s-1",
        toolCallId: "call-a",
        approvalId: null,
        status: "in_flight",
      },
    ]);
    h.events.failures.push(new Error("events table down"));

    await expect(
      h.svc.updateToolCallByToolCallId("s-1", "call-a", {
        toolName: "get_task",
        tier: "read",
        status: "ok",
      } as never),
    ).resolves.toBe(true);
    // 主链（台账行）已经写成功——事件写失败不能把它回滚或抛给调用方。
    expect(h.ledger[0].status).toBe("ok");
    expect(h.events.rows).toHaveLength(0);
  });

  it("装配里没有 manager（既有单测的仓储替身）⇒ 不抛、不写", async () => {
    await expect(
      recordToolCallTransition(undefined, {
        target: { by: "rowId", rowId: "tc-1" },
        fromStatus: null,
        toStatus: "ok",
        occurredAt: new Date(),
      }),
    ).resolves.toBeNull();
  });

  it("撞 (tool_call_id, seq) 唯一索引 ⇒ 重算重试一次后成功（只落一行）", async () => {
    const h = harness([
      {
        id: "tc-1",
        sessionId: "s-1",
        toolCallId: "call-a",
        approvalId: null,
        status: "in_flight",
      },
    ]);
    h.events.failures.push(
      Object.assign(new Error("duplicate key"), {
        code: "23505",
        constraint: "uq_agent_tool_call_events_tool_call_id_seq",
      }),
    );

    const ok = await h.svc.updateToolCallByToolCallId("s-1", "call-a", {
      toolName: "get_task",
      tier: "read",
      status: "ok",
    } as never);

    expect(ok).toBe(true);
    expect(h.events.query).toHaveBeenCalledTimes(2);
    expect(h.events.rows).toHaveLength(1);
    expect(h.events.rows[0].seq).toBe(1);
  });
});

/** `AgentToolCallTimelineService` 的装配（读面）。 */
function timelineHarness(input: {
  sessionCreatedBy?: string | null;
  found?: boolean;
  events?: Array<Partial<EventRow>>;
}) {
  const sessions = {
    requireById: jest.fn(async (id: string) => ({
      id,
      createdBy: input.sessionCreatedBy ?? "user:alice",
    })),
  };
  const toolCalls = {
    findOne: jest.fn(async () =>
      input.found === false ? null : { id: "tc-1" },
    ),
  };
  const events = {
    find: jest.fn(async (opts: { order?: { seq?: string } }) => {
      const rows = [...(input.events ?? [])];
      if (opts.order?.seq === "ASC") {
        rows.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      }
      return rows;
    }),
  };
  const svc = new AgentToolCallTimelineService(
    sessions as never,
    toolCalls as never,
    events as never,
  );
  return { svc, sessions, toolCalls, events };
}

describe("W40-1 · 时间线读面按 seq 升序", () => {
  it("按 seq 升序返回 from→to / 时刻 / detail，并透出单页上限", async () => {
    const h = timelineHarness({
      events: [
        {
          seq: 2,
          fromStatus: "in_flight",
          toStatus: "error",
          occurredAt: new Date("2026-12-26T02:00:02.000Z"),
          detail: { source: "update" },
        },
        {
          seq: 1,
          fromStatus: null,
          toStatus: "in_flight",
          occurredAt: new Date("2026-12-26T02:00:01.000Z"),
          detail: { source: "record" },
        },
      ],
    });

    const out = await h.svc.timeline({
      sessionId: "s-1",
      toolCallRowId: "tc-1",
      viewer: undefined,
    });

    expect(out.found).toBe(true);
    expect(out.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(out.events[0]).toMatchObject({
      fromStatus: null,
      toStatus: "in_flight",
      occurredAt: "2026-12-26T02:00:01.000Z",
    });
    expect(out.truncated).toBe(false);
    // 顺序由 SQL 保证（应用层不排序）：查询必须显式要 ASC + 单页上限 + 1。
    expect(h.events.find).toHaveBeenCalledWith(
      expect.objectContaining({
        order: { seq: "ASC" },
        take: AGENT_TOOL_CALL_TIMELINE_PAGE_MAX + 1,
      }),
    );
  });

  it("该会话没有这条调用 ⇒ found=false 且 events 为空（不冒充「零迁移」）", async () => {
    const h = timelineHarness({ found: false });
    const out = await h.svc.timeline({
      sessionId: "s-1",
      toolCallRowId: "tc-missing",
      viewer: undefined,
    });
    expect(out).toEqual({
      toolCallId: "tc-missing",
      found: false,
      events: [],
      truncated: false,
    });
    expect(h.events.find).not.toHaveBeenCalled();
  });

  it("非本人 USER ⇒ 同形 AGENT_SESSION_NOT_FOUND（不泄露存在性）", async () => {
    const h = timelineHarness({});
    await expect(
      h.svc.timeline({
        sessionId: "s-1",
        toolCallRowId: "tc-1",
        viewer: {
          id: 2,
          username: "bob",
          role: UserRole.USER,
        } as never,
      }),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(h.toolCalls.findOne).not.toHaveBeenCalled();
  });

  it("requireById 抛 AppError ⇒ 原样外抛（与 detail 端点同口径）", async () => {
    const h = timelineHarness({});
    h.sessions.requireById.mockRejectedValueOnce(
      new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: "s-x" }),
    );
    await expect(
      h.svc.timeline({ sessionId: "s-x", toolCallRowId: "tc-1" }),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });
});
