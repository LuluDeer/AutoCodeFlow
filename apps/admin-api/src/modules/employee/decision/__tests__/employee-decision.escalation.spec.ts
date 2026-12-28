import { EmployeeDecisionService } from "../employee-decision.service";
import {
  ESCALATION_DEDUPE_PREFIX,
  ESCALATION_PRINCIPAL_ID,
  type EscalationSweepResult,
} from "../employee-decision.service";
import type { EmployeeDecision } from "../../entities/employee-decision.entity";

/**
 * 升级链单测（假仓储 / 假工作项服务，无 DB）。
 *
 * 钉住四件事：
 *  - 有可裁决的主管 ⇒ 条件写升级 + 给**主管**建「待裁决」工作项；
 *  - 无主管（或主管不可裁决）⇒ 落 needs_human，不建单；
 *  - 幂等：第二轮扫描不到、以及「扫到了但条件写 0 行」两条路径都不重复建单；
 *  - `escalateOnArchive` 只动 proposed，且不清空既有的升级去向。
 */

const EMPLOYEE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MANAGER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ARCHIVED_MANAGER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DECISION_ID = "11111111-1111-4111-8111-111111111111";

function makeRow(overrides: Partial<EmployeeDecision> = {}): EmployeeDecision {
  return {
    id: DECISION_ID,
    employeeId: EMPLOYEE_ID,
    cloneId: null,
    threadId: null,
    kind: "fact",
    subjectType: "customer",
    subjectId: "acct-1",
    question: "预算以哪个为准？",
    options: [
      { key: "A", label: "10 万", impact: "保守" },
      { key: "B", label: "8 万", impact: "激进" },
    ],
    chosen: null,
    rationale: null,
    policyVersion: null,
    status: "proposed",
    decidedBy: null,
    needsHuman: false,
    slaAt: new Date("2026-01-01T00:30:00.000Z"),
    escalatedToEmployeeId: null,
    escalatedAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    decidedAt: null,
    ...overrides,
  };
}

/** FindOperator 的最小识别（只认本 spec 用到的 isNull / lessThanOrEqual）。 */
function isFindOperator(
  value: unknown,
): value is { type: string; value?: unknown } {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { type?: unknown }).type === "string" &&
    "value" in (value as Record<string, unknown>)
  );
}

function matches(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = row[key];
    if (isFindOperator(expected)) {
      if (expected.type === "isNull")
        return actual === null || actual === undefined;
      if (expected.type === "lessThanOrEqual") {
        return actual instanceof Date &&
          (expected.value as Date) instanceof Date
          ? actual.getTime() <= (expected.value as Date).getTime()
          : false;
      }
      throw new Error(`本 spec 不认识的 FindOperator: ${expected.type}`);
    }
    return actual === expected;
  });
}

function makeEmployee(overrides: Record<string, unknown> = {}) {
  return {
    id: EMPLOYEE_ID,
    managerId: MANAGER_ID,
    grade: "L1",
    status: "published",
    ...overrides,
  };
}

function harness() {
  const decisionRows: EmployeeDecision[] = [];
  // 两行：下属（L1，manager_id 指向主管）+ 主管本人（L2，未归档=可裁决）。
  const employeeRows: Record<string, unknown>[] = [
    makeEmployee(),
    makeEmployee({ id: MANAGER_ID, managerId: null, grade: "L2" }),
  ];
  const workItemCalls: { employeeId: string; dedupeKey?: string | null }[] = [];
  const workItems: Record<string, unknown>[] = [];
  const auditRows: Record<string, unknown>[] = [];

  const decisions = {
    find: jest.fn(
      async ({
        where,
        take,
      }: {
        where: Record<string, unknown>;
        take?: number;
      }) => {
        const hits = decisionRows.filter((row) =>
          matches(row as unknown as Record<string, unknown>, where),
        );
        return typeof take === "number" ? hits.slice(0, take) : hits;
      },
    ),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const hits = decisionRows.filter((row) =>
          matches(row as unknown as Record<string, unknown>, where),
        );
        for (const row of hits) Object.assign(row, patch);
        return { affected: hits.length };
      },
    ),
  };
  const employees = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        employeeRows.find((row) =>
          Object.entries(where).every(
            ([key, expected]) => row[key] === expected,
          ),
        ) ?? null
      );
    }),
  };
  const threads = { findOne: jest.fn(async () => null) };
  const auditActions = {
    save: jest.fn(async (value: Record<string, unknown>) => {
      auditRows.push(value);
      return value;
    }),
  };
  const workItemService = {
    create: jest.fn(
      async (dto: { employeeId: string; dedupeKey?: string | null }) => {
        workItemCalls.push(dto);
        const existing = workItems.find(
          (row) =>
            row.employeeId === dto.employeeId &&
            row.dedupeKey === dto.dedupeKey,
        );
        if (existing) return { deduped: true, row: existing };
        const row = { ...dto, id: `wi-${workItems.length + 1}` };
        workItems.push(row);
        return { deduped: false, row };
      },
    ),
  };

  const service = new EmployeeDecisionService(
    decisions as never,
    threads as never,
    auditActions as never,
    null as never,
    null as never,
    employees as never,
    workItemService as never,
  );
  return {
    service,
    decisionRows,
    employeeRows,
    workItemCalls,
    workItems,
    auditRows,
    decisions,
    employees,
    workItemService,
  };
}

const NOW = new Date("2026-01-01T01:00:00.000Z");

describe("EmployeeDecisionService · 升级链 escalateOverdue", () => {
  it("有可裁决的主管：条件写升级并给主管建「待裁决」工作项", async () => {
    const h = harness();
    h.decisionRows.push(makeRow());

    const result: EscalationSweepResult = await h.service.escalateOverdue(NOW);

    expect(result).toEqual({ escalated: 1, needsHuman: 0 });
    // 升级事实只落在这一条请示上，且写的是主管。
    expect(h.decisionRows[0].escalatedToEmployeeId).toBe(MANAGER_ID);
    expect(h.decisionRows[0].escalatedAt).toEqual(NOW);
    expect(h.decisionRows[0].needsHuman).toBe(false);
    // 条件写必须带 escalated_at IS NULL（并发闸），不是无条件 update。
    const [where, patch] = h.decisions.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(where).toEqual({
      id: DECISION_ID,
      status: "proposed",
      escalatedAt: expect.objectContaining({ type: "isNull" }),
    });
    expect(patch).toEqual({
      escalatedToEmployeeId: MANAGER_ID,
      escalatedAt: NOW,
    });
    // 工作项落在**主管**队列，幂等键按请示 id 稳定。
    expect(h.workItemCalls).toHaveLength(1);
    expect(h.workItemCalls[0]).toMatchObject({
      employeeId: MANAGER_ID,
      objectType: "internal",
      externalRef: `employee:${MANAGER_ID}`,
      source: "trigger",
      dedupeKey: `${ESCALATION_DEDUPE_PREFIX}${DECISION_ID}`,
    });
    // 审计：升给主管是 MANAGER_ESCALATED，principal 是系统主体。
    expect(h.auditRows).toHaveLength(1);
    expect(h.auditRows[0]).toMatchObject({
      capabilityId: "decision.escalate",
      principalId: ESCALATION_PRINCIPAL_ID,
      managerEmployeeId: MANAGER_ID,
      reasonCode: "MANAGER_ESCALATED",
      employeeId: EMPLOYEE_ID,
    });
  });

  it("无主管：置 needs_human 且不建工作项", async () => {
    const h = harness();
    h.employeeRows[0] = makeEmployee({ managerId: null });
    h.decisionRows.push(makeRow());

    const result = await h.service.escalateOverdue(NOW);

    expect(result).toEqual({ escalated: 0, needsHuman: 1 });
    expect(h.decisionRows[0].needsHuman).toBe(true);
    expect(h.decisionRows[0].escalatedAt).toEqual(NOW);
    expect(h.decisionRows[0].escalatedToEmployeeId).toBeNull();
    expect(h.workItemService.create).not.toHaveBeenCalled();
    expect(h.auditRows[0]).toMatchObject({
      reasonCode: "NEEDS_HUMAN",
      managerEmployeeId: null,
    });
  });

  it("主管已归档（不可裁决）：同样落 needs_human，不把待办塞给不会醒的人", async () => {
    const h = harness();
    h.employeeRows.push(
      makeEmployee({
        id: ARCHIVED_MANAGER_ID,
        grade: "L2",
        status: "archived",
      }),
    );
    h.employeeRows[0] = makeEmployee({ managerId: ARCHIVED_MANAGER_ID });
    h.decisionRows.push(makeRow());

    const result = await h.service.escalateOverdue(NOW);

    expect(result).toEqual({ escalated: 0, needsHuman: 1 });
    expect(h.decisionRows[0].needsHuman).toBe(true);
    expect(h.workItemService.create).not.toHaveBeenCalled();
  });

  it("幂等：跑两次不重复升级、不重复建单", async () => {
    const h = harness();
    h.decisionRows.push(makeRow());

    const first = await h.service.escalateOverdue(NOW);
    const second = await h.service.escalateOverdue(
      new Date(NOW.getTime() + 600_000),
    );

    expect(first).toEqual({ escalated: 1, needsHuman: 0 });
    // 第二轮扫描谓词 escalated_at IS NULL 已不命中 ⇒ 零动作。
    expect(second).toEqual({ escalated: 0, needsHuman: 0 });
    expect(h.workItemService.create).toHaveBeenCalledTimes(1);
    expect(h.auditRows).toHaveLength(1);
  });

  it("幂等：扫到了但条件写 0 行（另一副本刚升过）⇒ 不建单、不重复升级", async () => {
    const h = harness();
    const row = makeRow();
    h.decisionRows.push(row);
    // 模拟「扫描之后、条件写之前」另一个副本已经升级：条件写必然 0 行。
    h.decisions.update.mockImplementationOnce(async () => ({ affected: 0 }));

    const result = await h.service.escalateOverdue(NOW);

    expect(result).toEqual({ escalated: 0, needsHuman: 0 });
    expect(row.escalatedAt).toBeNull();
    expect(h.auditRows).toHaveLength(0);
  });

  it("只升级已到 SLA 的 proposed 行（未到期/已裁决的都不动）", async () => {
    const h = harness();
    h.decisionRows.push(
      makeRow({ id: "future", slaAt: new Date("2026-01-02T00:00:00.000Z") }),
      makeRow({
        id: "decided",
        status: "decided",
        chosen: "A",
        rationale: "已裁决",
      }),
      makeRow({ id: "due" }),
    );

    const result = await h.service.escalateOverdue(NOW);

    expect(result).toEqual({ escalated: 1, needsHuman: 0 });
    expect(h.decisionRows.map((row) => row.id)).toEqual([
      "future",
      "decided",
      "due",
    ]);
    expect(h.decisionRows[0].escalatedAt).toBeNull();
    expect(h.decisionRows[1].escalatedAt).toBeNull();
    expect(h.decisionRows[2].escalatedAt).toEqual(NOW);
  });
});

describe("EmployeeDecisionService · 归档接管 escalateOnArchive", () => {
  it("只把该员工 proposed 的请示置 needs_human 并写 escalated_at", async () => {
    const h = harness();
    h.decisionRows.push(
      makeRow({ id: "proposed-1" }),
      makeRow({ id: "proposed-2", needsHuman: false }),
      makeRow({
        id: "decided-1",
        status: "decided",
        chosen: "A",
        rationale: "已裁决",
      }),
    );

    const affected = await h.service.escalateOnArchive(EMPLOYEE_ID, NOW);

    expect(affected).toBe(2);
    expect(h.decisionRows[0].needsHuman).toBe(true);
    expect(h.decisionRows[1].needsHuman).toBe(true);
    expect(h.decisionRows[0].escalatedAt).toEqual(NOW);
    // 已裁决的行一个字段都不许动。
    expect(h.decisionRows[2].needsHuman).toBe(false);
    expect(h.decisionRows[2].escalatedAt).toBeNull();
    // 只按 employeeId + proposed 圈定，不碰别的员工。
    // update(where, patch) 是二参调用；只取 where 那一项。
    const [where] = h.decisions.update.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(where).toEqual({ employeeId: EMPLOYEE_ID, status: "proposed" });
  });

  it("保留既有升级去向（不抹掉曾经升给谁），可重复调用", async () => {
    const h = harness();
    h.decisionRows.push(
      makeRow({
        escalatedToEmployeeId: MANAGER_ID,
        escalatedAt: new Date("2026-01-01T00:40:00.000Z"),
      }),
    );

    const first = await h.service.escalateOnArchive(EMPLOYEE_ID, NOW);
    const second = await h.service.escalateOnArchive(EMPLOYEE_ID, NOW);

    expect(first).toBe(1);
    // 第二次仍然「命中 proposed」⇒ 计数为 1，但状态幂等（needsHuman 已为 true）。
    expect(second).toBe(1);
    expect(h.decisionRows[0].needsHuman).toBe(true);
    expect(h.decisionRows[0].escalatedToEmployeeId).toBe(MANAGER_ID);
    expect(h.decisionRows[0].escalatedAt).toEqual(NOW);
  });

  it("非 uuid 入参直接 0 行（不让库层抛 22P02）", async () => {
    const h = harness();
    h.decisionRows.push(makeRow());

    const affected = await h.service.escalateOnArchive("not-a-uuid", NOW);

    expect(affected).toBe(0);
    expect(h.decisions.update).not.toHaveBeenCalled();
  });
});
