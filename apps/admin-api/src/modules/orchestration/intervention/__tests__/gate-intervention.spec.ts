/**
 * 闸门节点（human_approval / wait_event）× 通用人工干预 —— **单测/内存替身**。
 *
 * ## 这份 spec 钉住的三条判定（对应 gate-intervention.util.ts 文件头的表）
 *
 * 1. cancel ⇒ 节点 cancelled + 待处置审批单收口成 `superseded`（`chosen` /
 *    `decided_by` 留空，不伪造裁决）+ 等待检查点原样保留（历史事实）；
 * 2. pause  ⇒ 节点 blocked，审批单 / 等待检查点**零写入**（写面里只有
 *    `orchestration_node_run` 与 `orchestration_run`），span 记下观测值；
 * 3. resume ⇒ 节点回 queued 的同时期限**续期**：`node_run.sla_at` 与
 *    `employee_decision.sla_at` 落同一个新时刻（否则闸门回 running 后永不升级、
 *    审批单也永远判不掉）。
 *
 * 外加两条既有语义的反证：终态节点上再干预仍是 409、幂等重放不产生第二张单 /
 * 第二次副作用（旧 token 的 409 在真 PG e2e 里断言，那里才有真租约与真传输层）。
 */
import { ErrorCode } from "../../../../common/errors/error-codes";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";
const NODE_ID = "33333333-3333-4333-8333-333333333333";
const EMP = "44444444-4444-4444-8444-444444444444";
const ALLOC = "55555555-5555-4555-8555-555555555555";
const TICKET = "66666666-6666-4666-8666-666666666666";
const GATE_SUBJECT_TYPE = "orchestration_node_run";
const SUBJECT = NODE + ":a1";

interface DecisionRow {
  id: string;
  subjectType: string;
  subjectId: string;
  status: string;
  chosen: string | null;
  decidedBy: string | null;
  rationale: string | null;
  decidedAt: string | null;
  slaAt: string;
}

function nodeRow(over: Record<string, unknown> = {}) {
  return {
    id: NODE,
    run_id: RUN,
    node_id: NODE_ID,
    state: "running",
    attempt: 1,
    assigned_employee_id: EMP,
    assigned_clone_id: null,
    owner_user_id: 991,
    result: null,
    dedupe_key: "d1",
    budget_allocation_id: ALLOC,
    input_snapshot: {},
    sla_at: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

/**
 * 内存替身：按 SQL 形态分流，并**真的**维护节点状态 / 审批单状态，因此断言落在
 * 「替身里的事实」而不是「调用了几次」—— 写错谓词（例如把 proposed 写成任意
 * 状态）会立刻让断言失败，而不是照样通过。
 */
function harness(over: Record<string, unknown> = {}) {
  const state = {
    node: nodeRow(),
    run: { id: RUN, trace_id: "t1", state: "paused" },
    binding: {
      employee_id: EMP,
      clone_id: null,
      owner_user_id: 991,
      grant_snapshot: {},
      policy_version: "p4b-1",
      manager_employee_id: null,
      human_owner_user_id: 991,
    },
    /** 闸门面：null 表示「不是闸门节点」（自由挂载的 node_run）。 */
    gate: {
      nodeType: "human_approval",
      config: { slaMs: 600_000 },
      slaMs: null,
    } as {
      nodeType: string;
      config: Record<string, unknown>;
      slaMs: number | null;
    } | null,
    checkpoints: [
      { seq: 2, kind: "await_approval", attempt: 1, nodeRunId: NODE },
    ],
    decisions: [
      {
        id: TICKET,
        subjectType: GATE_SUBJECT_TYPE,
        subjectId: SUBJECT,
        status: "proposed",
        chosen: null,
        decidedBy: null,
        rationale: null,
        decidedAt: null,
        slaAt: "2026-01-01T00:00:00.000Z",
      },
    ] as DecisionRow[],
    /** 已落库的干预幂等键（同一键再调用才 409，与真实唯一索引同口径）。 */
    interventionKeys: [] as string[],
    leases: {} as Record<string, Record<string, unknown>>,
    holderLeases: {} as Record<string, Array<Record<string, unknown>>>,
    reserved: [{ id: ALLOC }] as unknown[],
    edges: [] as Array<Record<string, unknown>>,
    nodes: [] as Array<Record<string, unknown>>,
    children: [] as Array<Record<string, unknown>>,
    writes: [] as Array<{ sql: string; params: unknown[] }>,
    ...over,
  } as any;

  const flatten = (sql: string): string => sql.replace(/\s+/g, " ").trim();

  const read = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<unknown> => {
    const s = flatten(sql);
    // 两条「按 id 求单据身份」的 SELECT 先判：它们与闸门 ref 查询共用同一个 JOIN。
    if (/n\."id" = ANY\(\$1::uuid\[\]\)/.test(s)) {
      const ids = params[0] as string[];
      return state.gate && ids.includes(state.node.id)
        ? [{ id: state.node.id, attempt: state.node.attempt }]
        : [];
    }
    if (/n\."run_id" = \$1::uuid/.test(s)) {
      return state.gate && state.node.state === "cancelled"
        ? [{ id: state.node.id, attempt: state.node.attempt }]
        : [];
    }
    if (/WHERE n\."id" = \$1::uuid/.test(s)) {
      return state.gate
        ? [
            {
              nodeType: state.gate.nodeType,
              config: state.gate.config,
              slaMs: state.gate.slaMs,
            },
          ]
        : [];
    }
    if (/AS "pendingTickets"/.test(s)) {
      const nodeRunId = String(params[0]);
      const attempt = Number(params[1]);
      const kind = String(params[2]);
      const subjectType = String(params[3]);
      const subjectId = String(params[4]);
      const latest = state.checkpoints
        .filter(
          (row: any) =>
            row.nodeRunId === nodeRunId &&
            row.attempt === attempt &&
            row.kind === kind,
        )
        .pop();
      return [
        {
          checkpointSeq: latest?.seq ?? null,
          pendingTickets: state.decisions.filter(
            (row: DecisionRow) =>
              row.subjectType === subjectType &&
              row.subjectId === subjectId &&
              row.status === "proposed",
          ).length,
        },
      ];
    }
    if (/WITH RECURSIVE "tree"/.test(s)) return state.children;
    if (
      /FROM "orchestration_node_run" WHERE "run_id" = \$1::uuid AND "state" = 'blocked'/.test(
        s,
      )
    ) {
      return state.node.state === "blocked" ? [state.node] : [];
    }
    if (/FROM "orchestration_node_run" WHERE "id" = \$1::uuid/.test(s)) {
      return [state.node];
    }
    if (/FROM "orchestration_node_run" WHERE "run_id" = \$1::uuid/.test(s)) {
      return state.nodes;
    }
    if (/FROM "orchestration_edge"/.test(s)) return state.edges;
    if (/FROM "orchestration_run"/.test(s)) return [state.run];
    if (/FROM "employee_node"/.test(s)) return [state.binding];
    if (/FROM "orchestration_intervention"/.test(s)) {
      return state.interventionKeys.includes(String(params[0]))
        ? [{ id: "intervention-" + String(params[0]) }]
        : [];
    }
    if (/FROM "budget_allocation"/.test(s)) return state.reserved;
    if (/FROM "resource_lease"/.test(s)) {
      if (/holder_run_id/.test(s)) {
        return state.holderLeases[String(params[0])] ?? [];
      }
      const row = state.leases[String(params[0])];
      return row ? [row] : [];
    }
    if (/WITH RECURSIVE "chain"/.test(s)) return [];
    if (/FROM "employee" WHERE/.test(s)) return [];
    return [];
  };

  const write = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<unknown> => {
    const s = flatten(sql);
    if (/INSERT INTO "orchestration_trace_span"/.test(s)) return [];
    if (/INSERT INTO "orchestration_intervention"/.test(s)) {
      state.interventionKeys.push(String(params[9]));
      return [];
    }
    if (/UPDATE "agent_run"/.test(s)) return [{ id: "agent-run-1" }];
    // 续期待处置审批单：只续仍 proposed 的那一张。
    if (
      /"employee_decision"/.test(s) &&
      /"sla_at" = \$2::timestamptz/.test(s)
    ) {
      const subjectType = String(params[0]);
      const slaAt = String(params[1]);
      const subjectId = String(params[2]);
      const hits = state.decisions.filter(
        (row: DecisionRow) =>
          row.subjectType === subjectType &&
          row.subjectId === subjectId &&
          row.status === "proposed",
      );
      for (const row of hits) row.slaAt = slaAt;
      return hits.map((row: DecisionRow) => ({ id: row.id, slaAt: row.slaAt }));
    }
    // 收口待处置审批单：superseded + rationale + decided_at，chosen/decided_by 不动。
    if (/"employee_decision"/.test(s) && /"status" = 'superseded'/.test(s)) {
      const subjectType = String(params[0]);
      const subjectIds = params[1] as string[];
      const rationale = String(params[2]);
      const hits = state.decisions.filter(
        (row: DecisionRow) =>
          row.subjectType === subjectType &&
          subjectIds.includes(row.subjectId) &&
          row.status === "proposed",
      );
      for (const row of hits) {
        row.status = "superseded";
        row.rationale = rationale;
        row.decidedAt = "2026-12-15T00:00:00.000Z";
      }
      return hits.map((row: DecisionRow) => ({ id: row.id }));
    }
    // 闸门 resume：回 queued 并续上期限（非闸门那条把 sla_at 置 NULL）。
    if (/"state" = 'queued', "sla_at" = \$2::timestamptz/.test(s)) {
      if (state.node.state !== "blocked" && state.node.state !== "escalated") {
        return [];
      }
      state.node.state = "queued";
      state.node.sla_at = String(params[1]);
      return [{ id: NODE, slaAt: state.node.sla_at }];
    }
    if (/"state" = 'queued', "sla_at" = NULL/.test(s)) {
      if (state.node.state !== "blocked" && state.node.state !== "escalated") {
        return [];
      }
      state.node.state = "queued";
      state.node.sla_at = null;
      return [{ id: NODE }];
    }
    if (/"orchestration_node_run"/.test(s) && /"state" = 'blocked'/.test(s)) {
      if (state.node.state === "succeeded") return [];
      state.node.state = "blocked";
      state.node.sla_at = String(params[1]);
      return [{ id: NODE }];
    }
    if (/"orchestration_node_run"/.test(s) && /"state" = 'cancelled'/.test(s)) {
      if (state.node.state === "succeeded" || state.node.state === "failed") {
        return [];
      }
      state.node.state = "cancelled";
      return [{ id: NODE }];
    }
    if (/UPDATE "orchestration_run" SET "state" = 'running'/.test(s)) {
      return state.run.state === "paused" ? [{ id: RUN }] : [];
    }
    if (/UPDATE "orchestration_run" SET "state" = 'paused'/.test(s)) {
      state.run.state = "paused";
      return [{ id: RUN }];
    }
    return read(sql, params);
  };

  const fakeDs = {
    query: jest.fn(read),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          state.writes.push({ sql: flatten(sql), params });
          return write(sql, params);
        }),
      }),
    ),
  };
  const leases = {
    acquire: jest.fn(async () => ({ id: "lease-9", fencingToken: 42 })),
    release: jest.fn(async () => undefined),
  };
  const budget = { release: jest.fn(async () => ({})) };
  return {
    service: new OrchestrationInterventionService(
      fakeDs as any,
      leases as any,
      budget as any,
    ),
    state,
    fakeDs,
    leases,
    budget,
  };
}

const admin = { userId: 1, role: "admin", employeeId: EMP };

function spanPayload(state: any): Record<string, unknown> {
  const write = state.writes.find((entry: any) =>
    /INSERT INTO "orchestration_trace_span"/.test(entry.sql),
  );
  expect(write).toBeDefined();
  return JSON.parse(String(write.params[13]));
}

/** 写面里是否出现过某张表（用于「零写入」的反证）。 */
function wroteTo(state: any, table: string): boolean {
  return state.writes.some((entry: any) =>
    entry.sql.includes('"' + table + '"'),
  );
}

describe("闸门节点 × 人工干预（单测/内存替身）", () => {
  describe("cancel：节点 cancelled + 审批单收口成 superseded", () => {
    it("把 proposed 审批单收口成 superseded，chosen/decided_by 留空，检查点不动", async () => {
      const h = harness();

      const handle = await h.service.cancel({
        runId: RUN,
        nodeRunId: NODE,
        reason: "现场要求立刻停止该审批",
        idempotencyKey: "gate-cancel-1",
        actor: admin,
      });

      // 节点终态
      expect(h.state.node.state).toBe("cancelled");
      // 审批单：明确非 pending 终态，且没有伪造裁决
      expect(h.state.decisions[0]).toMatchObject({
        status: "superseded",
        chosen: null,
        decidedBy: null,
      });
      expect(h.state.decisions[0].rationale).toContain("人工取消该节点");
      expect(h.state.decisions[0].rationale).toContain(
        "现场要求立刻停止该审批",
      );
      expect(h.state.decisions[0].decidedAt).not.toBeNull();
      // 等待检查点保持原样（历史事实，不删不改）
      expect(wroteTo(h.state, "agent_checkpoint")).toBe(false);
      // 收口写用的是闸门单据身份（<node_run>:a<attempt>），不是别的 subject
      const supersede = h.state.writes.find((entry: any) =>
        /"status" = 'superseded'/.test(entry.sql),
      );
      expect(supersede).toBeDefined();
      expect(supersede.params[0]).toBe(GATE_SUBJECT_TYPE);
      expect(supersede.params[1]).toEqual([SUBJECT]);
      // 审计：span 里能看到到底收口了哪张单
      expect(spanPayload(h.state)).toMatchObject({
        action: "cancel",
        gateTicketsSuperseded: [TICKET],
        gateTicketTerminalStatus: "superseded",
      });
      expect(handle.afterState).toBe("cancelled");
    });

    it("幂等重放：第二张单不会再产生，收口只在第一次发生", async () => {
      const h = harness();

      await h.service.cancel({
        runId: RUN,
        nodeRunId: NODE,
        reason: "取消",
        idempotencyKey: "gate-cancel-2",
        actor: admin,
      });
      // 节点已是 cancelled ⇒ 走幂等分支（只补审计行），审批单也已终态。
      h.state.writes = [];
      const handle = await h.service.cancel({
        runId: RUN,
        nodeRunId: NODE,
        reason: "取消",
        idempotencyKey: "gate-cancel-3",
        actor: admin,
      });

      expect(handle.idempotent).toBe(true);
      expect(spanPayload(h.state)).toMatchObject({
        idempotentCancel: true,
        gateTicketsSuperseded: [],
      });
      expect(h.state.decisions).toHaveLength(1);
      expect(h.state.decisions[0].status).toBe("superseded");
    });

    it("历史挂单自愈：节点早已 cancelled，重放时仍把遗留 proposed 收口", async () => {
      const h = harness();
      h.state.node.state = "cancelled";

      await h.service.cancel({
        runId: RUN,
        nodeRunId: NODE,
        reason: "清理历史挂单",
        idempotencyKey: "gate-cancel-4",
        actor: admin,
      });

      expect(h.state.decisions[0].status).toBe("superseded");
      expect(spanPayload(h.state)).toMatchObject({
        idempotentCancel: true,
        gateTicketsSuperseded: [TICKET],
      });
    });

    it("已终态节点上再取消 ⇒ 既有 409，且不碰审批单", async () => {
      const h = harness();
      h.state.node.state = "succeeded";

      await expect(
        h.service.cancel({
          runId: RUN,
          nodeRunId: NODE,
          reason: "取消",
          idempotencyKey: "gate-cancel-5",
          actor: admin,
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
      expect(h.state.decisions[0].status).toBe("proposed");
    });

    it("active 租约 + 旧 token ⇒ 409 FENCED（零写入，审批单不受影响）", async () => {
      const h = harness();
      h.state.leases["node:" + NODE] = {
        id: "lease-1",
        fencing_token: 7,
        expires_at: "2099-01-01T00:00:00.000Z",
      };

      await expect(
        h.service.cancel({
          runId: RUN,
          nodeRunId: NODE,
          reason: "取消",
          idempotencyKey: "gate-cancel-6",
          actor: admin,
          expectedFencingToken: "3",
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.RESOURCE_LEASE_FENCED });
      expect(h.state.writes).toHaveLength(0);
      expect(h.state.decisions[0].status).toBe("proposed");
    });
  });

  describe("pause：blocked 且等待事实零写入", () => {
    it("节点 blocked、审批单仍 proposed、检查点不动，span 记下观测值", async () => {
      const h = harness();

      const handle = await h.service.pause({
        runId: RUN,
        nodeRunId: NODE,
        reason: "先按住，等上游确认",
        idempotencyKey: "gate-pause-1",
        actor: admin,
      });

      expect(h.state.node.state).toBe("blocked");
      expect(h.state.decisions[0].status).toBe("proposed");
      expect(h.state.decisions[0].rationale).toBeNull();
      // 等待事实零写入：pause 只碰 node_run / orchestration_run / 审计面
      expect(wroteTo(h.state, "employee_decision")).toBe(false);
      expect(wroteTo(h.state, "agent_checkpoint")).toBe(false);
      expect(spanPayload(h.state)).toMatchObject({
        action: "pause",
        gate: "human_approval",
        gateWaitPreserved: true,
        gateWaitCheckpointSeq: 2,
        gatePendingTickets: 1,
      });
      expect(handle.pausedNodeRunIds).toEqual([NODE]);
    });

    it("非闸门节点不写闸门字段（不误判）", async () => {
      const h = harness();
      h.state.gate = null;

      await h.service.pause({
        runId: RUN,
        nodeRunId: NODE,
        reason: "暂停",
        idempotencyKey: "gate-pause-2",
        actor: admin,
      });

      const payload = spanPayload(h.state);
      expect(payload.gate).toBeUndefined();
      expect(payload.gateWaitPreserved).toBeUndefined();
    });
  });

  describe("resume：回 queued 并续期等待事实", () => {
    it("节点 sla_at 与审批单 sla_at 落同一个新期限，检查点不动", async () => {
      const h = harness();
      h.state.node.state = "blocked";
      const before = Date.now();

      await h.service.resume({
        runId: RUN,
        nodeRunId: NODE,
        reason: "上游已确认，继续",
        idempotencyKey: "gate-resume-1",
        actor: admin,
      });

      expect(h.state.node.state).toBe("queued");
      const renewed = new Date(String(h.state.node.sla_at));
      expect(Number.isFinite(renewed.getTime())).toBe(true);
      // 配置 slaMs=600000 ⇒ 约 now+10min，且已从旧期限（2026-01-01）往前推
      expect(renewed.getTime()).toBeGreaterThan(before + 500_000);
      expect(renewed.getTime()).toBeLessThan(before + 700_000);
      // 审批单续到同一时刻（否则 decide() 会因为旧期限过期永远 409）
      expect(h.state.decisions[0].slaAt).toBe(h.state.node.sla_at);
      expect(h.state.decisions[0].status).toBe("proposed");
      // 检查点仍然是那条等待登记：不新增、不删除、不改写
      expect(wroteTo(h.state, "agent_checkpoint")).toBe(false);
      expect(spanPayload(h.state)).toMatchObject({
        action: "resume",
        gate: "human_approval",
        gateRenewed: true,
        gateDeadlineSource: "config",
        gateRenewedTicketIds: [TICKET],
      });
    });

    it("没有配置期限时用 pause 约定的兜底期限（绝不写 NULL ⇒ 永不升级）", async () => {
      const h = harness();
      h.state.node.state = "blocked";
      h.state.gate = { nodeType: "wait_event", config: {}, slaMs: null };

      await h.service.resume({
        runId: RUN,
        nodeRunId: NODE,
        reason: "继续",
        idempotencyKey: "gate-resume-2",
        actor: admin,
      });

      expect(h.state.node.sla_at).not.toBeNull();
      const payload = spanPayload(h.state);
      expect(payload.gateDeadlineSource).toBe("pause_default");
      expect(payload.gateRenewed).toBe(true);
    });

    it("escalated 的升级处置 resume 同样续期（升级 SQL 也不许留 NULL）", async () => {
      const h = harness();
      h.state.node.state = "escalated";
      h.state.run.state = "running";

      await h.service.disposeEscalation({
        runId: RUN,
        nodeRunId: NODE,
        action: "resume",
        reason: "现场确认可以继续",
        idempotencyKey: "gate-escalation-resume-1",
        actor: admin,
      });

      expect(h.state.node.state).toBe("queued");
      expect(h.state.node.sla_at).not.toBeNull();
      expect(h.state.decisions[0].slaAt).toBe(h.state.node.sla_at);
      expect(spanPayload(h.state)).toMatchObject({
        disposition: "resume",
        gateRenewed: true,
      });
    });

    it("escalated 的升级处置 cancel 同样收口审批单", async () => {
      const h = harness();
      h.state.node.state = "escalated";
      h.state.run.state = "running";

      await h.service.disposeEscalation({
        runId: RUN,
        nodeRunId: NODE,
        action: "cancel",
        reason: "超时无人处理，强制收口",
        idempotencyKey: "gate-escalation-cancel-1",
        actor: admin,
      });

      expect(h.state.node.state).toBe("cancelled");
      expect(h.state.decisions[0].status).toBe("superseded");
      expect(h.state.decisions[0].chosen).toBeNull();
      expect(spanPayload(h.state)).toMatchObject({
        disposition: "cancel",
        gateTicketsSuperseded: [TICKET],
      });
    });

    it("旧 token 仍 409：仍有 active 租约时 resume 必须给匹配 token", async () => {
      const h = harness();
      h.state.node.state = "blocked";
      h.state.leases["node:" + NODE] = {
        id: "lease-1",
        fencing_token: 7,
        expires_at: "2099-01-01T00:00:00.000Z",
      };

      await expect(
        h.service.resume({
          runId: RUN,
          nodeRunId: NODE,
          reason: "继续",
          idempotencyKey: "gate-resume-3",
          actor: admin,
          expectedFencingToken: "3",
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.RESOURCE_LEASE_FENCED });
      // 零写入：节点仍是 blocked、审批单期限没动
      expect(h.state.node.state).toBe("blocked");
      expect(h.state.decisions[0].slaAt).toBe("2026-01-01T00:00:00.000Z");
    });
  });
});
