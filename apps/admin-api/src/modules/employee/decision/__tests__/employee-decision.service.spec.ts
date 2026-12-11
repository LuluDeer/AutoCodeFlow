import { EmployeeDecisionService } from "../employee-decision.service";
import type { EmployeeDecision } from "../../entities/employee-decision.entity";

function makeRow(overrides: Partial<EmployeeDecision> = {}): EmployeeDecision {
  return {
    id: "d-1",
    employeeId: "e-1",
    cloneId: "c-1",
    threadId: "t-1",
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
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    decidedAt: null,
    ...overrides,
  };
}

function harness() {
  const rows: EmployeeDecision[] = [];
  const auditRows: Record<string, unknown>[] = [];
  const steps: { sessionId: string; input: { content?: string | null } }[] = [];
  const log = jest.fn(async () => undefined);

  const decisions = {
    create: jest.fn((value: Partial<EmployeeDecision>) => ({
      ...makeRow({ id: `d-${rows.length + 1}`, createdAt: new Date() }),
      ...value,
    })),
    save: jest.fn(async (value: EmployeeDecision) => {
      const idx = rows.findIndex((r) => r.id === value.id);
      if (idx >= 0) rows[idx] = value;
      else rows.push(value);
      return value;
    }),
    findOne: jest.fn(
      async ({ where: { id } }: { where: { id: string } }) =>
        rows.find((r) => r.id === id) ?? null,
    ),
    findAndCount: jest.fn(async () => [rows, rows.length] as const),
  };
  const threads = {
    findOne: jest.fn(async () => ({ id: "t-1", cloneId: "c-1" })),
  };
  const auditActions = {
    save: jest.fn(async (value: Record<string, unknown>) => {
      auditRows.push(value);
      return value;
    }),
  };
  const sessions = {
    findById: jest.fn(async () => ({
      id: "s-1",
      createdBy: "user:101",
      contextJson: { employeeId: "e-1", cloneId: "c-1" },
    })),
    appendStep: jest.fn(
      async (sessionId: string, input: { content?: string | null }) => {
        steps.push({ sessionId, input });
        return { id: "step-1", seq: 1 };
      },
    ),
  };

  const service = new EmployeeDecisionService(
    decisions as never,
    threads as never,
    auditActions as never,
    sessions as never,
    { log } as never,
  );
  return {
    service,
    rows,
    auditRows,
    steps,
    decisions,
    threads,
    auditActions,
    sessions,
    log,
  };
}

const validArgs = {
  kind: "fact" as const,
  subjectType: "customer",
  subjectId: "acct-1",
  question: "预算以哪个为准？",
  options: [
    { key: "A", label: "10 万", impact: "保守" },
    { key: "B", label: "8 万", impact: "激进" },
  ],
  evidence: ["张三说 10 万", "李四说 8 万"],
};

describe("EmployeeDecisionService", () => {
  it("raise_decision 至少 2 个 option、key 唯一（非法零写入）", async () => {
    const h = harness();
    await expect(
      h.service.raiseFromSession(
        { ...validArgs, options: [validArgs.options[0]] },
        "s-1",
      ),
    ).rejects.toThrow(/至少 2 项/);
    await expect(
      h.service.raiseFromSession(
        {
          ...validArgs,
          options: [
            validArgs.options[0],
            { ...validArgs.options[1], key: "A" },
          ],
        },
        "s-1",
      ),
    ).rejects.toThrow(/key 重复/);
    expect(h.rows).toHaveLength(0);
    expect(h.steps).toHaveLength(0);
    expect(h.auditRows).toHaveLength(0);
  });

  it("raise_decision 创建 proposed + 30min SLA + ask step + audit，证据写入 options 信封", async () => {
    const h = harness();
    const dto = await h.service.raiseFromSession(validArgs, "s-1");
    expect(dto.status).toBe("proposed");
    expect(dto.decidedBy).toBeNull();
    expect(dto.options).toHaveLength(2);
    expect(dto.evidence).toEqual(["张三说 10 万", "李四说 8 万"]);
    const created = h.rows[0];
    expect(created.options).toMatchObject({ v: 1 });
    expect(
      Math.abs(
        new Date(dto.slaAt!).getTime() -
          new Date(dto.createdAt).getTime() -
          30 * 60 * 1000,
      ),
    ).toBeLessThan(1000);
    expect(h.steps).toHaveLength(1);
    expect(h.steps[0].input.content).toContain(`decisionId=${dto.id}`);
    expect(h.auditRows).toHaveLength(1);
    expect(h.auditRows[0]).toMatchObject({
      capabilityId: "decision.raise",
      cloneId: "c-1",
    });
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "decision.raise" }),
    );
  });

  it("resolve 校验 chosen ∈ options 且 rationale 非空", async () => {
    const h = harness();
    h.rows.push(makeRow());
    await expect(
      h.service.resolve("d-1", { chosen: "C", rationale: "x" }),
    ).rejects.toThrow(/chosen/);
    await expect(
      h.service.resolve("d-1", { chosen: "A", rationale: "   " }),
    ).rejects.toThrow(/rationale/);
    expect(h.rows[0].status).toBe("proposed");
  });

  it("resolve 人工收敛写 decided_by=human", async () => {
    const h = harness();
    h.rows.push(makeRow());
    const dto = await h.service.resolve("d-1", {
      chosen: "B",
      rationale: "业务负责人确认 8 万",
    });
    expect(dto.status).toBe("decided");
    expect(dto.decidedBy).toBe("human");
    expect(dto.chosen).toBe("B");
    expect(dto.needsHuman).toBe(false);
  });

  it("override 保留旧行 superseded 并新建一条 human decided 行（审计可追）", async () => {
    const h = harness();
    h.rows.push(
      makeRow({
        status: "decided",
        decidedBy: "brain",
        chosen: "A",
        rationale: "AI 建议",
      }),
    );
    const dto = await h.service.override("d-1", {
      chosen: "B",
      rationale: "人工覆盖：以李四为准",
    });
    expect(h.rows).toHaveLength(2);
    expect(h.rows[0].status).toBe("superseded");
    expect(h.rows[0].decidedBy).toBe("brain");
    expect(dto.id).not.toBe("d-1");
    expect(dto.status).toBe("decided");
    expect(dto.decidedBy).toBe("human");
    expect(dto.chosen).toBe("B");
    expect(h.auditRows[0]).toMatchObject({
      capabilityId: "decision.override",
    });
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "decision.override",
        detail: expect.objectContaining({
          supersededId: "d-1",
          replacementId: dto.id,
        }),
      }),
    );
  });

  it("markNeedsHuman 保持 proposed、不写 chosen/decided_by（fail-closed）", async () => {
    const h = harness();
    h.rows.push(makeRow());
    const dto = await h.service.markNeedsHuman("d-1", "AI_LOW_CONFIDENCE");
    expect(dto.status).toBe("proposed");
    expect(dto.needsHuman).toBe(true);
    expect(dto.chosen).toBeNull();
    expect(dto.decidedBy).toBeNull();
    expect(h.auditRows[0]).toMatchObject({ reasonCode: "AI_LOW_CONFIDENCE" });
  });
});
