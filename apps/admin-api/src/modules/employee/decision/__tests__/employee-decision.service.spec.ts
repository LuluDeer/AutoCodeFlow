import { EmployeeDecisionService } from "../employee-decision.service";
import type { EmployeeDecision } from "../../entities/employee-decision.entity";

const EMPLOYEE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MANAGER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_MANAGER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TARGET_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function makeRow(overrides: Partial<EmployeeDecision> = {}): EmployeeDecision {
  return {
    id: "d-1",
    employeeId: EMPLOYEE_ID,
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
    // 迁移 1790000000365：升级链两列。缺省「未升级」——超时扫描的幂等闸就是
    // escalatedAt IS NULL，所以夹具必须显式写 null，不能省略。
    escalatedToEmployeeId: null,
    escalatedAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    decidedAt: null,
    ...overrides,
  };
}

function makeEmployee(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: MANAGER_ID,
    managerId: null,
    grade: "L2",
    status: "published",
    ...overrides,
  };
}

function harness(options: { session?: Record<string, unknown> | null } = {}) {
  const rows: EmployeeDecision[] = [];
  const employees: Record<string, unknown>[] = [];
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
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((row) =>
          Object.entries(where).every(([key, expected]) => {
            const actual = (row as unknown as Record<string, unknown>)[key];
            if (
              expected &&
              typeof expected === "object" &&
              (expected as { type?: string }).type === "isNull"
            ) {
              return actual === null || actual === undefined;
            }
            return actual === expected;
          }),
        ) ?? null,
    ),
    findAndCount: jest.fn(async () => [rows, rows.length] as const),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Partial<EmployeeDecision>,
      ) => {
        const row = rows.find((r) =>
          Object.entries(where).every(
            ([key, expected]) =>
              (r as unknown as Record<string, unknown>)[key] === expected,
          ),
        );
        if (!row) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      },
    ),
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
    findById: jest.fn(async () =>
      options.session === undefined
        ? {
            id: "s-1",
            kind: "employee_chat",
            createdBy: "user:101",
            contextJson: { employeeId: EMPLOYEE_ID, cloneId: "c-1" },
          }
        : options.session,
    ),
    appendStep: jest.fn(
      async (sessionId: string, input: { content?: string | null }) => {
        steps.push({ sessionId, input });
        return { id: "step-1", seq: 1 };
      },
    ),
  };
  const employeeRepo = {
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        employees.find((row) =>
          Object.entries(where).every(
            ([key, expected]) => row[key] === expected,
          ),
        ) ?? null,
    ),
  };

  const service = new EmployeeDecisionService(
    decisions as never,
    threads as never,
    auditActions as never,
    sessions as never,
    { log } as never,
    employeeRepo as never,
  );
  return {
    service,
    rows,
    employees,
    auditRows,
    steps,
    decisions,
    threads,
    auditActions,
    sessions,
    employeeRepo,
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

describe("EmployeeDecisionService · raiseLeaseConflictAsk（P2-C）", () => {
  const conflict = {
    sessionId: "s-1",
    resourceKey: "task:t1",
    holderRunId: "session-b",
    expiresAt: "2026-12-14T00:02:00.000Z",
  };

  it("employee_chat：创建 strategy decision + ask step，question/options/evidence 形状固定", async () => {
    const h = harness();

    const dto = await h.service.raiseLeaseConflictAsk(conflict);

    expect(dto).not.toBeNull();
    expect(dto!.kind).toBe("strategy");
    expect(dto!.subjectType).toBe("resource_lease");
    expect(dto!.subjectId).toBe("task:t1");
    expect(dto!.status).toBe("proposed");
    expect(dto!.question).toContain("task:t1");
    expect(dto!.question).toContain("session-b");
    expect(dto!.question).toContain("2026-12-14T00:02:00.000Z");
    expect(dto!.options.map((o) => o.key)).toEqual([
      "wait",
      "take_over",
      "cancel",
    ]);
    expect(dto!.evidence).toEqual([
      "resourceKey=task:t1",
      "holderRunId=session-b",
      "expiresAt=2026-12-14T00:02:00.000Z",
    ]);
    expect(h.rows).toHaveLength(1);
    expect(h.steps).toHaveLength(1);
    expect(h.steps[0].input.content).toContain(`decisionId=${dto!.id}`);
    expect(h.auditRows[0]).toMatchObject({
      capabilityId: "decision.raise",
      cloneId: "c-1",
    });
  });

  it("同 employee + clone + 资源二次冲突 ⇒ 返回既有 proposed，不重复创建/appendStep", async () => {
    const h = harness();

    const first = await h.service.raiseLeaseConflictAsk(conflict);
    const second = await h.service.raiseLeaseConflictAsk({
      ...conflict,
      holderRunId: "session-c",
    });

    expect(second).not.toBeNull();
    expect(second!.id).toBe(first!.id);
    expect(h.rows).toHaveLength(1);
    expect(h.steps).toHaveLength(1);
    expect(h.auditRows).toHaveLength(1);
  });

  it("幂等键含 cloneId：同员工不同 clone 的同资源冲突各建一条", async () => {
    const h = harness();
    const first = await h.service.raiseLeaseConflictAsk(conflict);
    h.sessions.findById.mockResolvedValueOnce({
      id: "s-1",
      kind: "employee_chat",
      createdBy: "user:102",
      contextJson: { employeeId: EMPLOYEE_ID, cloneId: "c-2" },
    });

    const second = await h.service.raiseLeaseConflictAsk(conflict);

    expect(second).not.toBeNull();
    expect(second!.id).not.toBe(first!.id);
    expect(h.rows).toHaveLength(2);
  });

  it("非 employee_chat（employee_run）⇒ 返回 null 且零写入", async () => {
    const h = harness({
      session: {
        id: "s-1",
        kind: "employee_run",
        createdBy: "system:cron",
        contextJson: { employeeId: EMPLOYEE_ID, cloneId: "c-1" },
      },
    });

    await expect(h.service.raiseLeaseConflictAsk(conflict)).resolves.toBeNull();

    expect(h.rows).toHaveLength(0);
    expect(h.steps).toHaveLength(0);
    expect(h.auditRows).toHaveLength(0);
  });

  it("sessionId 缺失 / session 不存在 / 会话服务未装配 ⇒ 返回 null", async () => {
    const missingId = harness();
    await expect(
      missingId.service.raiseLeaseConflictAsk({
        ...conflict,
        sessionId: undefined,
      }),
    ).resolves.toBeNull();

    const missingSession = harness({ session: null });
    await expect(
      missingSession.service.raiseLeaseConflictAsk(conflict),
    ).resolves.toBeNull();

    const h = harness();
    const unwired = new EmployeeDecisionService(
      h.decisions as never,
      h.threads as never,
      h.auditActions as never,
      null as never,
    );
    await expect(unwired.raiseLeaseConflictAsk(conflict)).resolves.toBeNull();
  });
});

describe("EmployeeDecisionService · resolveByManager（P3-B）", () => {
  const DECISION_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  function seed(h: ReturnType<typeof harness>): void {
    h.rows.push(makeRow({ id: DECISION_ID, employeeId: TARGET_ID }));
    h.employees.push(
      makeEmployee({ id: MANAGER_ID, grade: "L2", status: "published" }),
      makeEmployee({
        id: TARGET_ID,
        managerId: MANAGER_ID,
        grade: "L1",
      }),
    );
  }

  it("L2 直接主管成功：decided_by=manager + audit manager_employee_id/principalId/reasonCode", async () => {
    const h = harness();
    seed(h);

    const dto = await h.service.resolveByManager(DECISION_ID, MANAGER_ID, {
      chosen: "A",
      rationale: "主管确认按书面 10 万",
    });

    expect(dto.status).toBe("decided");
    expect(dto.decidedBy).toBe("manager");
    expect(dto.chosen).toBe("A");
    expect(dto.needsHuman).toBe(false);
    expect(h.auditRows[h.auditRows.length - 1]).toMatchObject({
      capabilityId: "decision.resolve",
      managerEmployeeId: MANAGER_ID,
      principalId: `employee:${MANAGER_ID}`,
      reasonCode: "MANAGER_APPROVED",
    });
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "decision.resolve",
        detail: expect.objectContaining({
          decisionBy: "manager",
          managerEmployeeId: MANAGER_ID,
        }),
      }),
    );
  });

  it("非 L2（L1 员工）→ 403 EMPLOYEE_DECISION_MANAGER_FORBIDDEN，decision 不变", async () => {
    const h = harness();
    seed(h);
    h.employees[0] = makeEmployee({
      id: MANAGER_ID,
      grade: "L1",
      status: "published",
    });

    await expect(
      h.service.resolveByManager(DECISION_ID, MANAGER_ID, {
        chosen: "A",
        rationale: "x",
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DECISION_MANAGER_FORBIDDEN",
    });
    expect(h.rows[0].status).toBe("proposed");
    expect(h.auditRows).toHaveLength(0);
  });

  it("已归档 L2 → 403（status='archived' 不允许裁决）", async () => {
    const h = harness();
    seed(h);
    h.employees[0] = makeEmployee({
      id: MANAGER_ID,
      grade: "L2",
      status: "archived",
    });

    await expect(
      h.service.resolveByManager(DECISION_ID, MANAGER_ID, {
        chosen: "A",
        rationale: "x",
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DECISION_MANAGER_FORBIDDEN",
    });
    expect(h.rows[0].status).toBe("proposed");
  });

  it("非直接主管 L2 → 403，decision 不变", async () => {
    const h = harness();
    seed(h);
    h.employees.push(
      makeEmployee({ id: OTHER_MANAGER_ID, grade: "L2", status: "published" }),
    );

    await expect(
      h.service.resolveByManager(DECISION_ID, OTHER_MANAGER_ID, {
        chosen: "A",
        rationale: "x",
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DECISION_MANAGER_FORBIDDEN",
    });
    expect(h.rows[0].status).toBe("proposed");
  });

  it("已终态 → 409 EMPLOYEE_DECISION_NOT_PENDING", async () => {
    const h = harness();
    seed(h);
    h.rows[0] = makeRow({
      id: DECISION_ID,
      employeeId: TARGET_ID,
      status: "decided",
      decidedBy: "human",
      chosen: "B",
    });

    await expect(
      h.service.resolveByManager(DECISION_ID, MANAGER_ID, {
        chosen: "A",
        rationale: "x",
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DECISION_NOT_PENDING",
    });
  });

  it("chosen 非 options[].key → 400，且不落审计", async () => {
    const h = harness();
    seed(h);

    await expect(
      h.service.resolveByManager(DECISION_ID, MANAGER_ID, {
        chosen: "Z",
        rationale: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(h.rows[0].status).toBe("proposed");
    expect(h.auditRows).toHaveLength(0);
  });

  it("resolveByManagerFromSession：manager 只从会话 context 取；缺上下文 → AppError", async () => {
    const h = harness({
      session: {
        id: "s-1",
        kind: "employee_run",
        createdBy: "system:schedule",
        contextJson: { employeeId: MANAGER_ID },
      },
    });
    seed(h);

    const dto = await h.service.resolveByManagerFromSession("s-1", {
      decisionId: DECISION_ID,
      chosen: "A",
      rationale: "主管确认",
    });
    expect(dto.decidedBy).toBe("manager");

    const missing = harness({
      session: {
        id: "s-1",
        kind: "employee_run",
        createdBy: "system:schedule",
        contextJson: {},
      },
    });
    await expect(
      missing.service.resolveByManagerFromSession("s-1", {
        decisionId: DECISION_ID,
        chosen: "A",
        rationale: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    await expect(
      h.service.resolveByManagerFromSession(undefined, {
        decisionId: DECISION_ID,
        chosen: "A",
        rationale: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });
});

describe("EmployeeDecisionService · raiseLeaseConflictAsk 并发 23505（P3-B）", () => {
  const conflict = {
    sessionId: "s-1",
    resourceKey: "task:t1",
    holderRunId: "session-b",
    expiresAt: "2026-12-14T00:02:00.000Z",
  };

  it("命中 uq_employee_decision_lease_proposed ⇒ 回读既有 proposed，不重复 appendStep/审计", async () => {
    const h = harness();
    const existing = makeRow({
      id: "existing-1",
      subjectType: "resource_lease",
      subjectId: "task:t1",
      status: "proposed",
    });
    jest
      .spyOn(h.service, "raiseFromSession")
      .mockImplementationOnce(async () => {
        h.rows.push(existing);
        throw Object.assign(new Error("duplicate key"), {
          code: "23505",
          constraint: "uq_employee_decision_lease_proposed",
        });
      });

    const dto = await h.service.raiseLeaseConflictAsk(conflict);

    expect(dto).not.toBeNull();
    expect(dto!.id).toBe("existing-1");
    expect(h.steps).toHaveLength(0);
    expect(h.auditRows).toHaveLength(0);
  });

  it("其它唯一约束的 23505 照抛，不误吞", async () => {
    const h = harness();
    const err = Object.assign(new Error("other unique"), {
      code: "23505",
      constraint: "uq_something_else",
    });
    jest.spyOn(h.service, "raiseFromSession").mockRejectedValueOnce(err);

    await expect(h.service.raiseLeaseConflictAsk(conflict)).rejects.toBe(err);
  });
});
