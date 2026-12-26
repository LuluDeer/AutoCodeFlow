/**
 * Wave 34 · W34-3：`delegate_to_employee` 的规格与执行体。
 *
 * 本 spec 钉三件事：
 *  ① spec 形状——**参数里没有 fromEmployeeId**（身份不可自证），tier=write，
 *     effectBound=persisted（交接正文会进编排 contextSnapshot），无 approvalRequired；
 *  ② 主体只来自会话快照——模型塞进来的 fromEmployeeId 被忽略，而不是「被校验」；
 *  ③ 失败零写入——无会话 / 无员工主体 / 参数不合法时 propose 一次都不调用。
 */
import {
  DELEGATE_NO_SUBJECT_NOTE,
  DELEGATE_TOOL_NAME,
  DELEGATE_TOOL_SPEC,
  executeDelegateToEmployee,
  type DelegateProposalInput,
  type DelegateSessionSubject,
  type DelegateToolDeps,
} from "../delegate-tool";

const TO = "11111111-1111-4111-8111-111111111111";
const PARENT = "22222222-2222-4222-8222-222222222222";
const FROM = "33333333-3333-4333-8333-333333333333";

function makeDeps(overrides: Partial<DelegateToolDeps> = {}) {
  const calls: {
    input: DelegateProposalInput;
    subject: DelegateSessionSubject;
  }[] = [];
  const deps: DelegateToolDeps = {
    loadSessionSubject: async () => ({ employeeId: FROM, actorUserId: 7 }),
    proposeAsEmployee: async (input, subject) => {
      calls.push({ input, subject });
      return {
        id: "44444444-4444-4444-8444-444444444444",
        status: "pending",
        fromEmployeeId: subject.employeeId,
        toEmployeeId: input.toEmployeeId,
        rootId: "44444444-4444-4444-8444-444444444444",
        depth: 1,
      };
    },
    ...overrides,
  };
  return { deps, calls };
}

const CTX = { sessionId: "session-1" };

describe("delegate_to_employee · 规格", () => {
  it("tier=write、effectBound=persisted、resourceKind=none，且不挂逐工具审批", () => {
    expect(DELEGATE_TOOL_SPEC.name).toBe(DELEGATE_TOOL_NAME);
    expect(DELEGATE_TOOL_SPEC.tier).toBe("write");
    // 交接正文会进 contextSnapshot，成为接收方无人值守执行时的依据 ⇒ 不是 call。
    expect(DELEGATE_TOOL_SPEC.effectBound).toBe("persisted");
    expect(DELEGATE_TOOL_SPEC.resourceKind).toBe("none");
    // 审批位置在接收方的 accept，提前让发起人点头挡不住真正该挡的东西。
    expect(DELEGATE_TOOL_SPEC.approvalRequired).toBeUndefined();
  });

  it("参数里没有 fromEmployeeId（发起方只取会话快照）", () => {
    const props = DELEGATE_TOOL_SPEC.parameters.properties as Record<
      string,
      unknown
    >;
    expect(Object.keys(props).sort()).toEqual([
      "dueAt",
      "expectedOutcome",
      "handoffNote",
      "parentDelegationId",
      "title",
      "toEmployeeId",
    ]);
    expect(DELEGATE_TOOL_SPEC.parameters.additionalProperties).toBe(false);
  });

  it("自由文本字段登记为 freeTextFields（交接正文会带换行 / 标点）", () => {
    expect([...(DELEGATE_TOOL_SPEC.freeTextFields ?? [])].sort()).toEqual([
      "expectedOutcome",
      "handoffNote",
      "title",
    ]);
  });
});

describe("delegate_to_employee · 执行体", () => {
  it("正常路径：只落 pending，返回未决项而不是「已交办完成」", async () => {
    const { deps, calls } = makeDeps();
    const result = await executeDelegateToEmployee(
      {
        toEmployeeId: TO,
        title: "  对账差异跟进  ",
        handoffNote: "客户 A 的账单与流水不一致",
        expectedOutcome: "给出差异清单",
      },
      CTX,
      deps,
    );
    expect(calls).toHaveLength(1);
    // 规范化：标题去空白；可选项没给就落 null（不是 undefined）。
    expect(calls[0].input.title).toBe("对账差异跟进");
    expect(calls[0].input.toEmployeeId).toBe(TO);
    expect(calls[0].input.dueAt).toBeNull();
    expect(calls[0].input.parentDelegationId).toBeNull();
    expect(calls[0].subject).toEqual({ employeeId: FROM, actorUserId: 7 });
    expect(result).toMatchObject({
      ok: true,
      // 非阻塞：不等回执、不挂起回合。
      blocking: false,
      status: "pending",
      fromEmployeeId: FROM,
      toEmployeeId: TO,
      awaiting: { step: "accept", byEmployeeId: TO },
    });
    expect(String(result.pendingHint)).toContain("pending");
  });

  it("模型塞进来的 fromEmployeeId 被忽略（身份不可自证）", async () => {
    const { deps, calls } = makeDeps();
    await executeDelegateToEmployee(
      {
        toEmployeeId: TO,
        title: "t",
        handoffNote: "h",
        // 攻击面：让工具「以别人名义」派活。类型上不允许，所以显式断言到宽松形状。
        fromEmployeeId: "99999999-9999-4999-8999-999999999999",
      } as unknown as Record<string, unknown>,
      CTX,
      deps,
    );
    expect(calls[0].subject.employeeId).toBe(FROM);
    expect(Object.keys(calls[0].input)).not.toContain("fromEmployeeId");
  });

  it("parentDelegationId 给了就透传（链位置由服务层算）", async () => {
    const { deps, calls } = makeDeps();
    await executeDelegateToEmployee(
      {
        toEmployeeId: TO,
        title: "t",
        handoffNote: "h",
        parentDelegationId: PARENT,
      },
      CTX,
      deps,
    );
    expect(calls[0].input.parentDelegationId).toBe(PARENT);
  });

  it("没有服务端会话 ⇒ 抛错且零写入", async () => {
    const { deps, calls } = makeDeps();
    await expect(
      executeDelegateToEmployee(
        { toEmployeeId: TO, title: "t", handoffNote: "h" },
        {},
        deps,
      ),
    ).rejects.toThrow(/sessionId/);
    expect(calls).toHaveLength(0);
  });

  it("会话解析不出员工主体 ⇒ 抛稳定文案且零写入", async () => {
    const { deps, calls } = makeDeps({ loadSessionSubject: async () => null });
    await expect(
      executeDelegateToEmployee(
        { toEmployeeId: TO, title: "t", handoffNote: "h" },
        CTX,
        deps,
      ),
    ).rejects.toThrow(DELEGATE_NO_SUBJECT_NOTE);
    expect(calls).toHaveLength(0);
  });

  it("主体形状不合法（actorUserId 非正整数）同样 fail-closed", async () => {
    const { deps, calls } = makeDeps({
      loadSessionSubject: async () => ({ employeeId: FROM, actorUserId: 0 }),
    });
    await expect(
      executeDelegateToEmployee(
        { toEmployeeId: TO, title: "t", handoffNote: "h" },
        CTX,
        deps,
      ),
    ).rejects.toThrow(DELEGATE_NO_SUBJECT_NOTE);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [
      "toEmployeeId 不是 uuid",
      { toEmployeeId: "not-a-uuid", title: "t", handoffNote: "h" },
      /toEmployeeId/,
    ],
    [
      "title 为空",
      { toEmployeeId: TO, title: "   ", handoffNote: "h" },
      /title/,
    ],
    [
      "handoffNote 为空",
      { toEmployeeId: TO, title: "t", handoffNote: "" },
      /handoffNote/,
    ],
    [
      "title 超长",
      { toEmployeeId: TO, title: "x".repeat(201), handoffNote: "h" },
      /title/,
    ],
    [
      "handoffNote 超长",
      { toEmployeeId: TO, title: "t", handoffNote: "x".repeat(4001) },
      /handoffNote/,
    ],
    [
      "parentDelegationId 不是 uuid",
      {
        toEmployeeId: TO,
        title: "t",
        handoffNote: "h",
        parentDelegationId: "x",
      },
      /parentDelegationId/,
    ],
  ])("参数不合法：%s ⇒ 抛错且零写入", async (_label, args, pattern) => {
    const { deps, calls } = makeDeps();
    await expect(
      executeDelegateToEmployee(args as Record<string, unknown>, CTX, deps),
    ).rejects.toThrow(pattern);
    expect(calls).toHaveLength(0);
  });

  it("参数不是对象 ⇒ 抛错且零写入", async () => {
    const { deps, calls } = makeDeps();
    await expect(
      executeDelegateToEmployee(
        [] as unknown as Record<string, unknown>,
        CTX,
        deps,
      ),
    ).rejects.toThrow(/JSON object/);
    expect(calls).toHaveLength(0);
  });
});
