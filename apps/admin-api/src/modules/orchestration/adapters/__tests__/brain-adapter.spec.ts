import type { DataSource } from "typeorm";

import type { BrainDecisionService } from "../../../employee/decision/brain-decision.service";
import type { EmployeeDecisionService } from "../../../employee/decision/employee-decision.service";
import type { EmployeeDecisionResponseDto } from "../../../employee/decision/dto/employee-decision.dto";
import type { OrchestrationBrainDecisionInput } from "../../join/dto/join.dto";
import { OrchestrationBrainDecisionAdapter } from "../orchestration-brain-decision.adapter";

/**
 * 单测：只钉 adapter 自己的契约搬运（映射 / 失败语义 / 红档不设旁路）。
 * 真 PG + 真 EmployeeDecisionService/BrainDecisionService 由
 * `brain-adapter.real-pg.spec.ts` 承担。
 */

const EMPLOYEE_ID = "11111111-1111-4111-8111-111111111111";
const CLONE_ID = "22222222-2222-4222-8222-222222222222";
const NODE_RUN_ID = "33333333-3333-4333-8333-333333333333";
const RUN_ID = "44444444-4444-4444-8444-444444444444";
const NODE_ID = "55555555-5555-4555-8555-555555555555";
const BRANCH_A = "66666666-6666-4666-8666-666666666666";
const BRANCH_B = "77777777-7777-4777-8777-777777777777";

interface Harness {
  adapter: OrchestrationBrainDecisionAdapter;
  brainDecide: jest.Mock;
  query: jest.Mock;
  save: jest.Mock;
  create: jest.Mock;
}

function makeHarness(
  options: { nodeRun?: Record<string, unknown> | null; binding?: unknown } = {},
): Harness {
  const nodeRun =
    options.nodeRun === undefined
      ? {
          id: NODE_RUN_ID,
          run_id: RUN_ID,
          node_id: NODE_ID,
          assigned_employee_id: EMPLOYEE_ID,
          assigned_clone_id: CLONE_ID,
          input_snapshot: { policyVersion: "p4b-pg" },
        }
      : options.nodeRun;
  const binding =
    options.binding === undefined
      ? [{ employee_id: EMPLOYEE_ID, clone_id: CLONE_ID }]
      : options.binding;

  const query = jest.fn(async (sql: string) => {
    if (sql.includes('"orchestration_node_run"')) {
      return nodeRun ? [nodeRun] : [];
    }
    if (sql.includes('"employee_node"')) return binding;
    return [];
  });
  const create = jest.fn((value: Record<string, unknown>) => ({
    id: "saved-decision-id",
    ...value,
  }));
  const save = jest.fn(async (value: Record<string, unknown>) => value);
  const brainDecide = jest.fn<Promise<EmployeeDecisionResponseDto>, [string]>();

  const dataSource = {
    query,
    getRepository: () => ({ create, save }),
  } as unknown as DataSource;

  const adapter = new OrchestrationBrainDecisionAdapter(
    dataSource,
    {} as unknown as EmployeeDecisionService,
    { decide: brainDecide } as unknown as BrainDecisionService,
  );
  return { adapter, brainDecide, query, save, create };
}

function decisionDto(
  overrides: Partial<EmployeeDecisionResponseDto> = {},
): EmployeeDecisionResponseDto {
  return {
    id: "decided-row-id",
    employeeId: EMPLOYEE_ID,
    cloneId: CLONE_ID,
    threadId: null,
    kind: "strategy",
    subjectType: "decision",
    subjectId: NODE_RUN_ID,
    question: "q",
    options: [
      { key: BRANCH_A, label: "A", impact: "" },
      { key: BRANCH_B, label: "B", impact: "" },
    ],
    evidence: [],
    chosen: null,
    rationale: null,
    policyVersion: null,
    status: "proposed",
    decidedBy: null,
    needsHuman: false,
    slaAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    decidedAt: null,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<OrchestrationBrainDecisionInput> = {},
): OrchestrationBrainDecisionInput {
  return {
    runId: RUN_ID,
    nodeRunId: NODE_RUN_ID,
    policyVersion: "p4b-pg",
    branchResults: [
      {
        nodeRunId: BRANCH_A,
        state: "succeeded",
        result: { secret: "raw" },
        budgetRu: "1.5",
      },
      { nodeRunId: BRANCH_B, state: "failed", result: null, budgetRu: null },
    ],
    options: [BRANCH_A, BRANCH_B, "none"],
    ...overrides,
  };
}

describe("OrchestrationBrainDecisionAdapter（单测）", () => {
  it("成功裁决：映射 chosen/rationale/decidedBy/policyVersion/slaAt 与 decisionId", async () => {
    const h = makeHarness();
    h.brainDecide.mockResolvedValue(
      decisionDto({
        id: "decided-row-id",
        chosen: BRANCH_A,
        rationale: "分支 A 成功且预算充足",
        policyVersion: "v1",
        status: "decided",
        decidedBy: "brain",
        needsHuman: false,
        slaAt: "2026-12-01T00:30:00.000Z",
      }),
    );

    const out = await h.adapter.decide(makeInput());

    expect(h.brainDecide).toHaveBeenCalledWith("saved-decision-id");
    expect(out).toEqual({
      decisionId: "decided-row-id",
      chosen: BRANCH_A,
      rationale: "分支 A 成功且预算充足",
      decidedBy: "brain",
      policyVersion: "v1",
      brainVersion: null,
      needsHuman: false,
      slaAt: "2026-12-01T00:30:00.000Z",
    });
  });

  it("needsHuman：不回报 chosen/decidedBy，保留 slaAt 供 join 走 needs_human", async () => {
    const h = makeHarness();
    h.brainDecide.mockResolvedValue(
      decisionDto({
        id: "needs-human-id",
        chosen: null,
        rationale: null,
        status: "proposed",
        decidedBy: null,
        needsHuman: true,
        slaAt: "2026-12-01T00:30:00.000Z",
      }),
    );

    const out = await h.adapter.decide(makeInput());

    expect(out).not.toBeNull();
    expect(out?.needsHuman).toBe(true);
    expect(out?.decisionId).toBe("needs-human-id");
    expect(out?.chosen).toBeNull();
    expect(out?.decidedBy).toBeNull();
    expect(out?.slaAt).toBe("2026-12-01T00:30:00.000Z");
  });

  it("缺员工上下文：返回 null 且不建行、不调裁决引擎", async () => {
    const h = makeHarness({
      nodeRun: {
        id: NODE_RUN_ID,
        run_id: RUN_ID,
        node_id: NODE_ID,
        assigned_employee_id: null,
        assigned_clone_id: null,
        input_snapshot: {},
      },
      binding: [],
    });

    const out = await h.adapter.decide(makeInput());

    expect(out).toBeNull();
    expect(h.save).not.toHaveBeenCalled();
    expect(h.brainDecide).not.toHaveBeenCalled();
  });

  it("run_id 与入参不符：返回 null（不跨 run 建裁决行）", async () => {
    const h = makeHarness();
    const out = await h.adapter.decide(makeInput({ runId: BRANCH_A }));
    expect(out).toBeNull();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("options 少于 2 项（无分支）：返回 null，让 join 走 409 fail-closed", async () => {
    const h = makeHarness();
    const out = await h.adapter.decide(makeInput({ options: ["none"] }));
    expect(out).toBeNull();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("红档不设旁路：建行 subjectType=decision 且 adapter 自己绝不置 decided/human", async () => {
    const h = makeHarness();
    h.brainDecide.mockResolvedValue(
      decisionDto({ needsHuman: true, slaAt: null }),
    );

    await h.adapter.decide(makeInput());

    expect(h.create).toHaveBeenCalledTimes(1);
    const created = h.create.mock.calls[0][0] as Record<string, unknown>;
    // 既有 isRedTier 的候选集含 decision / decision.*；adapter 不得换 subjectType 绕开。
    expect(created.subjectType).toBe("decision");
    expect(created.subjectId).toBe(NODE_RUN_ID);
    expect(created.status).toBe("proposed");
    expect(created.decidedBy).toBeNull();
    expect(created.chosen).toBeNull();
    expect(created.needsHuman).toBe(false);
    expect(created.kind).toBe("strategy");
    expect(created.employeeId).toBe(EMPLOYEE_ID);
    expect(created.cloneId).toBe(CLONE_ID);
    expect(created.slaAt).toBeInstanceOf(Date);
  });

  it("evidence 只带分支键名/状态/预算，不序列化分支 result 原文", async () => {
    const h = makeHarness();
    h.brainDecide.mockResolvedValue(decisionDto({ chosen: BRANCH_A }));

    await h.adapter.decide(makeInput());

    const created = h.create.mock.calls[0][0] as { options: unknown };
    const serialized = JSON.stringify(created.options);
    expect(serialized).not.toContain("raw");
    expect(serialized).toContain(BRANCH_A);
    expect(serialized).toContain("succeeded");
    expect(serialized).toContain('"v":1');
  });

  it("裁决引擎抛错：返回 null 而不是未分类异常", async () => {
    const h = makeHarness();
    h.brainDecide.mockRejectedValue(new Error("boom"));

    await expect(h.adapter.decide(makeInput())).resolves.toBeNull();
  });

  it("非 UUID 的 nodeRunId：直接返回 null（不查库）", async () => {
    const h = makeHarness();
    const out = await h.adapter.decide(makeInput({ nodeRunId: "not-a-uuid" }));
    expect(out).toBeNull();
    expect(h.query).not.toHaveBeenCalled();
  });
});
