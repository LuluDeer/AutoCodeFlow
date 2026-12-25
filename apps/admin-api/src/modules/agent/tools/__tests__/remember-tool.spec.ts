/**
 * C05 · `remember` 工具的单测（第 2 级：内存替身）。
 *
 * 断言的是「工具不替治理面做决定」：
 *  ① 参数形状：多余参数（员工/属主/会话）硬拒绝，rememberFact 零调用；
 *  ② 域白名单：缺省只有 private，role/task 必须由装配方放开；
 *  ③ 主体：只认服务端写入的 createdBy + contextJson.employeeId；
 *  ④ 委派：成功路径 rememberFact 恰一次，入参形状正确（含来源会话/步骤）；
 *  ⑤ 失败原因：服务侧 AppError 的 errorCode 与文案透传给模型。
 */
import type {
  RememberFactInput,
  RememberFactResult,
} from "../../../memory/remember-fact.service";
import {
  REMEMBER_TOOL_SPEC,
  executeRememberTool,
  type RememberToolDeps,
} from "../remember-tool";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const STEP_ID = "22222222-2222-4222-8222-222222222222";

function result(
  overrides: Partial<RememberFactResult> = {},
): RememberFactResult {
  return {
    id: "mem-1",
    employeeId: "emp-1",
    scope: "private",
    kind: "fact",
    content: "结账日 5 号",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    duplicate: false,
    dedupeKey: "f".repeat(64),
    threadId: null,
    ...overrides,
  };
}

function makeDeps(
  overrides: Partial<RememberToolDeps> = {},
): RememberToolDeps & { rememberFact: jest.Mock } {
  return {
    loadSession: jest.fn(async () => ({
      kind: "employee_chat",
      createdBy: "user:7",
      contextJson: { employeeId: "emp-1" },
    })),
    rememberFact: jest.fn(async () => result()),
    resolveOwnerUserId: jest.fn(async () => 7),
    ...overrides,
  } as RememberToolDeps & { rememberFact: jest.Mock };
}

const CTX = { sessionId: SESSION_ID, stepId: STEP_ID };

describe("REMEMBER_TOOL_SPEC", () => {
  it("名称为 remember，写面且效果持久化（会进后续提示）", () => {
    expect(REMEMBER_TOOL_SPEC.name).toBe("remember");
    expect(REMEMBER_TOOL_SPEC.tier).toBe("write");
    expect(REMEMBER_TOOL_SPEC.effectBound).toBe("persisted");
    expect(REMEMBER_TOOL_SPEC.resourceKind).toBe("none");
    // 不逐条人工审批：无人值守会话必须能沉淀；更高门槛由域白名单表达。
    expect(REMEMBER_TOOL_SPEC.approvalRequired).toBeUndefined();
  });

  it("参数只暴露 scope/kind/text，正文声明为自由文本", () => {
    expect(REMEMBER_TOOL_SPEC.parameters).toMatchObject({
      type: "object",
      required: ["scope", "kind", "text"],
      additionalProperties: false,
    });
    const properties = (
      REMEMBER_TOOL_SPEC.parameters as {
        properties: Record<string, unknown>;
      }
    ).properties;
    expect(Object.keys(properties).sort()).toEqual(["kind", "scope", "text"]);
    expect(REMEMBER_TOOL_SPEC.freeTextFields).toEqual(["text"]);
  });
});

describe("executeRememberTool — 参数形状", () => {
  it.each([
    ["null", null],
    ["数组", []],
    ["字符串", "remember"],
  ])("参数是 %s → 抛错且零写入", async (_label, args) => {
    const deps = makeDeps();
    await expect(executeRememberTool(args as never, CTX, deps)).rejects.toThrow(
      /参数必须是对象/,
    );
    expect(deps.rememberFact).not.toHaveBeenCalled();
  });

  it("多余参数（employeeId / ownerUserId / sessionId）→ 硬拒绝且零写入", async () => {
    const deps = makeDeps();
    await expect(
      executeRememberTool(
        {
          scope: "private",
          kind: "fact",
          text: "x",
          employeeId: "emp-evil",
          ownerUserId: 999,
        },
        CTX,
        deps,
      ),
    ).rejects.toThrow(/不允许的参数/);
    expect(deps.rememberFact).not.toHaveBeenCalled();
  });

  it("缺省只允许 private：role/task 一律拒绝并说明未授予", async () => {
    for (const scope of ["role", "task"]) {
      const deps = makeDeps();
      await expect(
        executeRememberTool({ scope, kind: "fact", text: "x" }, CTX, deps),
      ).rejects.toThrow(/scope 仅允许 private/);
      expect(deps.rememberFact).not.toHaveBeenCalled();
    }
  });

  it("显式放开 role 后放行（放开是治理决定，不是默认）", async () => {
    const deps = makeDeps({ allowedScopes: ["private", "role"] });
    deps.rememberFact.mockResolvedValueOnce(result({ scope: "role" }));
    const out = (await executeRememberTool(
      { scope: "role", kind: "fact", text: "岗位事实" },
      CTX,
      deps,
    )) as { ok: boolean; scope: string };
    expect(out.scope).toBe("role");
    expect(deps.rememberFact).toHaveBeenCalledTimes(1);
  });

  it("kind 非法 → 抛错且零写入", async () => {
    const deps = makeDeps();
    await expect(
      executeRememberTool(
        { scope: "private", kind: "note", text: "x" },
        CTX,
        deps,
      ),
    ).rejects.toThrow(/kind 仅接受 fact\/episode\/experience/);
    expect(deps.rememberFact).not.toHaveBeenCalled();
  });

  it("text 空 / 纯空白 → 抛错且零写入", async () => {
    const deps = makeDeps();
    await expect(
      executeRememberTool(
        { scope: "private", kind: "fact", text: "   " },
        CTX,
        deps,
      ),
    ).rejects.toThrow(/text 不能为空/);
    expect(deps.rememberFact).not.toHaveBeenCalled();
  });

  it("缺会话上下文 → 抛错且零写入", async () => {
    const deps = makeDeps();
    await expect(
      executeRememberTool(
        { scope: "private", kind: "fact", text: "x" },
        null,
        deps,
      ),
    ).rejects.toThrow(/缺少会话上下文/);
    expect(deps.rememberFact).not.toHaveBeenCalled();
  });
});

describe("executeRememberTool — 主体解析（与上下文注入同源）", () => {
  it("会话不存在 → 拒绝", async () => {
    const deps = makeDeps({ loadSession: jest.fn(async () => null) });
    await expect(
      executeRememberTool(
        { scope: "private", kind: "fact", text: "x" },
        CTX,
        deps,
      ),
    ).rejects.toThrow(/会话不存在/);
    expect(deps.rememberFact).not.toHaveBeenCalled();
  });

  it.each([
    ["user:alice", { employeeId: "emp-1" }],
    ["system:schedule", { employeeId: "emp-1" }],
    ["user:7", {}],
    ["user:7", { extra: { employeeId: 42 } }],
  ])(
    "createdBy=%s contextJson=%j → 主体不可证明，拒绝",
    async (createdBy, contextJson) => {
      const deps = makeDeps({
        loadSession: jest.fn(async () => ({ createdBy, contextJson }) as never),
      });
      if (createdBy === "user:alice") {
        // username 主体 + employeeId 齐全时是**可解析**的，必须走到 owner 解析；
        // 这里 alice 的 owner 解析返回 null 才算不可证明。
        deps.resolveOwnerUserId = jest.fn(async () => null);
        await expect(
          executeRememberTool(
            { scope: "private", kind: "fact", text: "x" },
            CTX,
            deps,
          ),
        ).rejects.toThrow(/无法解析会话用户主体/);
      } else {
        await expect(
          executeRememberTool(
            { scope: "private", kind: "fact", text: "x" },
            CTX,
            deps,
          ),
        ).rejects.toThrow(/主体不可证明/);
      }
      expect(deps.rememberFact).not.toHaveBeenCalled();
    },
  );

  it("user:<数字id> 主体：直接用数字，不调 resolveOwnerUserId", async () => {
    const deps = makeDeps({
      loadSession: jest.fn(async () => ({
        createdBy: "user:42",
        contextJson: { extra: { employeeId: "emp-wb" } },
      })),
    });
    await executeRememberTool(
      { scope: "private", kind: "fact", text: "x" },
      CTX,
      deps,
    );
    expect(deps.resolveOwnerUserId).not.toHaveBeenCalled();
    expect(deps.rememberFact).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: "emp-wb", ownerUserId: 42 }),
    );
  });

  it("username 主体：经 resolveOwnerUserId 解析后写入", async () => {
    const deps = makeDeps({
      loadSession: jest.fn(async () => ({
        createdBy: "user:alice",
        contextJson: { employeeId: "emp-9" },
      })),
      resolveOwnerUserId: jest.fn(async () => 11),
    });
    await executeRememberTool(
      { scope: "private", kind: "fact", text: "x" },
      CTX,
      deps,
    );
    expect(deps.resolveOwnerUserId).toHaveBeenCalledWith("alice");
    expect(deps.rememberFact).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: "emp-9", ownerUserId: 11 }),
    );
  });
});

describe("executeRememberTool — 委派口径", () => {
  it("成功路径：入参形状正确（员工/属主/域/种类/正文/来源会话+步骤）", async () => {
    const deps = makeDeps();
    const out = (await executeRememberTool(
      { scope: "private", kind: "experience", text: "  复盘：先看队列深度  " },
      CTX,
      deps,
    )) as { ok: boolean; memoryId: string; duplicate: boolean };

    expect(out).toEqual({
      ok: true,
      memoryId: "mem-1",
      scope: "private",
      kind: "fact",
      duplicate: false,
    });
    const input = deps.rememberFact.mock.calls[0][0] as RememberFactInput;
    expect(input).toEqual({
      employeeId: "emp-1",
      ownerUserId: 7,
      scope: "private",
      kind: "experience",
      // 正文原样传入：trim 与长度校验只在服务端做一次（不双重改写）。
      text: "  复盘：先看队列深度  ",
      sourceSessionId: SESSION_ID,
      sourceStepId: STEP_ID,
    });
  });

  it("stepId 为 null 时照常写入（来源步骤可空，来源会话不可空）", async () => {
    const deps = makeDeps();
    await executeRememberTool(
      { scope: "private", kind: "fact", text: "x" },
      {
        sessionId: SESSION_ID,
        stepId: null,
      },
      deps,
    );
    expect(deps.rememberFact).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceStepId: null,
        sourceSessionId: SESSION_ID,
      }),
    );
  });

  it("duplicate=true 如实回传（二次写入不产生新行）", async () => {
    const deps = makeDeps();
    deps.rememberFact.mockResolvedValueOnce(
      result({ duplicate: true, id: "mem-old" }),
    );
    const out = (await executeRememberTool(
      { scope: "private", kind: "fact", text: "x" },
      CTX,
      deps,
    )) as { duplicate: boolean; memoryId: string };
    expect(out).toMatchObject({ duplicate: true, memoryId: "mem-old" });
  });
});

describe("executeRememberTool — 失败原因透传", () => {
  it("服务侧 AppError（带 errorCode）→ 文案含错误码", async () => {
    const deps = makeDeps();
    deps.rememberFact.mockRejectedValueOnce(
      Object.assign(new Error("scope=team 只能由人写入"), {
        errorCode: "VALIDATION_FAILED",
      }),
    );
    await expect(
      executeRememberTool(
        { scope: "private", kind: "fact", text: "x" },
        CTX,
        deps,
      ),
    ).rejects.toThrow(/remember: VALIDATION_FAILED: scope=team/);
  });

  it("普通异常 → 收敛为「写入失败」并保留原因", async () => {
    const deps = makeDeps();
    deps.rememberFact.mockRejectedValueOnce(new Error("connection reset"));
    await expect(
      executeRememberTool(
        { scope: "private", kind: "fact", text: "x" },
        CTX,
        deps,
      ),
    ).rejects.toThrow(/写入失败：connection reset/);
  });
});
