/**
 * R288-C · private 记忆上下文注入的单测（纯函数 + 端口替身）。
 * 真 PG 隔离断言在 test/r288-memory-context-real-pg.e2e-spec.ts。
 */
import {
  PRIVATE_MEMORY_CONTEXT_MAX_ROWS,
  renderPrivateMemoryContext,
  resolvePrivateMemorySubject,
  setPrivateMemoryContextPorts,
  withPrivateMemoryContext,
} from "../private-memory-context";

afterEach(() => setPrivateMemoryContextPorts(null));

describe("resolvePrivateMemorySubject — 无主体 fail-closed", () => {
  it("只认 user:<username> + contextJson.employeeId", () => {
    expect(
      resolvePrivateMemorySubject({
        kind: "chat",
        createdBy: "user:alice",
        contextJson: { employeeId: "emp-1", ownerUserId: 999 },
      }),
    ).toEqual({ employeeId: "emp-1", ownerUsername: "alice" });
  });

  it.each([
    ["system:schedule", { employeeId: "emp-1" }],
    ["system:employee_trigger", { employeeId: "emp-1" }],
    ["user:unknown", { employeeId: "emp-1" }],
    [null, { employeeId: "emp-1" }],
    ["user:alice", {}],
    ["user:alice", null],
  ])("createdBy=%s context=%j → null", (createdBy, contextJson) => {
    expect(
      resolvePrivateMemorySubject({ createdBy, contextJson } as never),
    ).toBeNull();
  });
});

describe("renderPrivateMemoryContext — 预算与形状", () => {
  it("无行 → 空串（不输出裸标题）", () => {
    expect(renderPrivateMemoryContext([])).toBe("");
    expect(renderPrivateMemoryContext(null)).toBe("");
  });

  it("逐行渲染，超预算整行停止且总量不超上限", () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      content: `记忆${i}：` + "很长的内容".repeat(20),
    }));
    const section = renderPrivateMemoryContext(rows, { maxTokens: 160 });
    expect(section).toContain("## 私人记忆");
    expect(section).toContain("记忆0：");
    expect(section).not.toContain("记忆19：");
    // 与 agent-context 同口径：CJK 1 token/字，ASCII 4 字符/token。
    const cjk = (section.match(/[\u2e80-\u9fff\uff00-\uffef]/g) ?? []).length;
    const other = section.length - cjk;
    expect(cjk + Math.ceil(other / 4)).toBeLessThanOrEqual(160);
  });

  it("预算小到装不下标题 → 空串（绝不输出半截标题）", () => {
    expect(
      renderPrivateMemoryContext([{ content: "x" }], { maxTokens: 1 }),
    ).toBe("");
  });

  it("单条正文按字符上限截断，超长内容不会挤占后续记忆", () => {
    const section = renderPrivateMemoryContext(
      [{ content: "甲".repeat(500) }, { content: "乙".repeat(10) }],
      { maxTokens: 100, maxCharsPerMemory: 50 },
    );
    expect(section).toContain("甲".repeat(50) + "…");
    expect(section).toContain("乙".repeat(10));
    expect(section).not.toContain("甲".repeat(51));
  });
});

describe("withPrivateMemoryContext — 隔离与 fail-closed", () => {
  const ROWS = {
    1: [{ content: "ALICE_ONLY" }],
    2: [{ content: "BOB_ONLY" }],
  };

  function makePorts() {
    const listPrivate = jest.fn(
      async (_employeeId: string, ownerUserId: number) => ({
        data: ROWS[ownerUserId as 1 | 2] ?? [],
      }),
    );
    const resolveOwnerUserId = jest.fn(async (username: string) =>
      username === "alice" ? 1 : username === "bob" ? 2 : null,
    );
    return { listPrivate, resolveOwnerUserId, onError: jest.fn() };
  }

  it("端口缺席 → 原样返回 base", async () => {
    expect(
      await withPrivateMemoryContext({ createdBy: "user:alice" }, "BASE"),
    ).toBe("BASE");
  });

  it("A 只能看到 A 的召回结果，B 只能看到 B 的", async () => {
    const ports = makePorts();
    setPrivateMemoryContextPorts(ports);
    const sessionA = {
      createdBy: "user:alice",
      contextJson: { employeeId: "emp-1" },
    };
    const sessionB = {
      createdBy: "user:bob",
      contextJson: { employeeId: "emp-1" },
    };
    const a = await withPrivateMemoryContext(sessionA, "BASE");
    const b = await withPrivateMemoryContext(sessionB, "BASE");
    expect(a).toContain("ALICE_ONLY");
    expect(a).not.toContain("BOB_ONLY");
    expect(b).toContain("BOB_ONLY");
    expect(b).not.toContain("ALICE_ONLY");
    expect(ports.listPrivate).toHaveBeenCalledWith(
      "emp-1",
      1,
      1,
      PRIVATE_MEMORY_CONTEXT_MAX_ROWS,
    );
  });

  it("伪造 contextJson.ownerUserId 不改变 owner（不能自证身份）", async () => {
    const ports = makePorts();
    setPrivateMemoryContextPorts(ports);
    const b = await withPrivateMemoryContext(
      {
        createdBy: "user:bob",
        contextJson: { employeeId: "emp-1", ownerUserId: 1 },
      },
      "BASE",
    );
    expect(b).not.toContain("ALICE_ONLY");
    expect(b).toContain("BOB_ONLY");
    expect(ports.listPrivate).toHaveBeenCalledWith(
      "emp-1",
      2,
      1,
      PRIVATE_MEMORY_CONTEXT_MAX_ROWS,
    );
  });

  it("system 主体零注入：连 listPrivate 都不调用", async () => {
    const ports = makePorts();
    setPrivateMemoryContextPorts(ports);
    const out = await withPrivateMemoryContext(
      {
        kind: "employee_run",
        createdBy: "system:schedule",
        contextJson: { employeeId: "emp-1", ownerUserId: 1 },
      },
      "BASE",
    );
    expect(out).toBe("BASE");
    expect(ports.listPrivate).not.toHaveBeenCalled();
    expect(ports.resolveOwnerUserId).not.toHaveBeenCalled();
  });

  it("用户查不到 / 查询失败 → fail-closed，不抛错", async () => {
    const ports = makePorts();
    ports.resolveOwnerUserId.mockResolvedValueOnce(null);
    setPrivateMemoryContextPorts(ports);
    expect(
      await withPrivateMemoryContext(
        { createdBy: "user:ghost", contextJson: { employeeId: "e" } },
        "BASE",
      ),
    ).toBe("BASE");

    const failing = makePorts();
    failing.listPrivate.mockRejectedValueOnce(new Error("pg down"));
    setPrivateMemoryContextPorts(failing);
    expect(
      await withPrivateMemoryContext(
        { createdBy: "user:alice", contextJson: { employeeId: "e" } },
        "BASE",
      ),
    ).toBe("BASE");
    expect(failing.onError).toHaveBeenCalled();
  });
});
