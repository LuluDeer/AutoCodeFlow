/**
 * ADR-055：dispatch_to_my_node 归属收窄单测（内存替身级）。
 * 断言实际副作用：拒绝路径 trigger 零调用；放行路径 trigger 恰一次且
 * 主体/会话参数正确。
 */
import {
  dispatchToMyNode,
  parseEmployeeChatUserId,
  type DispatchToMyNodeDeps,
} from "../dispatch-to-my-node";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const TASK_ID = "22222222-2222-4222-8222-222222222222";
const EXECUTOR_ID = "33333333-3333-4333-8333-333333333333";

function makeDeps(
  overrides: Partial<DispatchToMyNodeDeps> = {},
): DispatchToMyNodeDeps & { trigger: jest.Mock } {
  return {
    loadSession: jest.fn(async () => ({
      kind: "employee_chat",
      createdBy: "user:7",
    })),
    loadTask: jest.fn(async () => ({
      id: TASK_ID,
      ownerUserId: 7,
      executorId: EXECUTOR_ID,
    })),
    listMyNodes: jest.fn(async () => [
      {
        id: "node-1",
        ownerUserId: 7,
        executorId: EXECUTOR_ID,
        capabilityProfile: "personal",
        status: "online",
      },
    ]),
    trigger: jest.fn(async () => ({ id: "exec-1", status: "pending" })),
    ...overrides,
  } as DispatchToMyNodeDeps & { trigger: jest.Mock };
}

describe("parseEmployeeChatUserId", () => {
  it("只接受 user:<数字 id>", () => {
    expect(parseEmployeeChatUserId("user:7")).toBe(7);
    expect(parseEmployeeChatUserId("user:alice")).toBeNull();
    expect(parseEmployeeChatUserId("7")).toBeNull();
    expect(parseEmployeeChatUserId(null)).toBeNull();
    expect(parseEmployeeChatUserId("user:0")).toBeNull();
  });
});

describe("dispatchToMyNode", () => {
  it("本人任务 pin 本人 personal 节点 → 派发一次，主体与会话正确", async () => {
    const deps = makeDeps();
    const out = (await dispatchToMyNode(
      { taskId: TASK_ID, params: { a: 1 } },
      SESSION_ID,
      deps,
    )) as { ok: boolean; nodeId: string };
    expect(out.ok).toBe(true);
    expect(out.nodeId).toBe("node-1");
    expect(deps.trigger).toHaveBeenCalledTimes(1);
    expect(deps.trigger).toHaveBeenCalledWith(TASK_ID, { a: 1 }, 7, SESSION_ID);
  });

  it("控制面参数（executorId/userId）硬拒绝，零派发", async () => {
    const deps = makeDeps();
    await expect(
      dispatchToMyNode(
        { taskId: TASK_ID, executorId: EXECUTOR_ID },
        SESSION_ID,
        deps,
      ),
    ).rejects.toThrow("不允许的参数");
    expect(deps.trigger).not.toHaveBeenCalled();
  });

  it("非 employee_chat 会话拒绝，零派发", async () => {
    const deps = makeDeps({
      loadSession: jest.fn(async () => ({
        kind: "employee_run",
        createdBy: "user:7",
      })),
    });
    await expect(
      dispatchToMyNode({ taskId: TASK_ID }, SESSION_ID, deps),
    ).rejects.toThrow("仅 employee_chat");
    expect(deps.trigger).not.toHaveBeenCalled();
  });

  it("他人/无主任务拒绝，零派发", async () => {
    for (const ownerUserId of [8, null]) {
      const deps = makeDeps({
        loadTask: jest.fn(async () => ({
          id: TASK_ID,
          ownerUserId,
          executorId: EXECUTOR_ID,
        })),
      });
      await expect(
        dispatchToMyNode({ taskId: TASK_ID }, SESSION_ID, deps),
      ).rejects.toThrow("不属于当前用户");
      expect(deps.trigger).not.toHaveBeenCalled();
    }
  });

  it("未 pin 执行器拒绝，零派发", async () => {
    const deps = makeDeps({
      loadTask: jest.fn(async () => ({
        id: TASK_ID,
        ownerUserId: 7,
        executorId: null,
      })),
    });
    await expect(
      dispatchToMyNode({ taskId: TASK_ID }, SESSION_ID, deps),
    ).rejects.toThrow("未钉定执行器");
    expect(deps.trigger).not.toHaveBeenCalled();
  });

  it("pin 到 shared/他人/已吊销节点拒绝，零派发", async () => {
    const cases = [
      // 本人节点列表里没有该 executor（pin 的是他人或 shared 节点）
      [],
      [
        {
          id: "node-1",
          ownerUserId: 7,
          executorId: EXECUTOR_ID,
          capabilityProfile: "shared",
          status: "online",
        },
      ],
      [
        {
          id: "node-1",
          ownerUserId: 7,
          executorId: EXECUTOR_ID,
          capabilityProfile: "personal",
          status: "revoked",
        },
      ],
    ];
    for (const nodes of cases) {
      const deps = makeDeps({ listMyNodes: jest.fn(async () => nodes) });
      await expect(
        dispatchToMyNode({ taskId: TASK_ID }, SESSION_ID, deps),
      ).rejects.toThrow("不是你的 personal 节点");
      expect(deps.trigger).not.toHaveBeenCalled();
    }
  });

  it("会话主体不可解析（user:username）拒绝，零派发", async () => {
    const deps = makeDeps({
      loadSession: jest.fn(async () => ({
        kind: "employee_chat",
        createdBy: "user:alice",
      })),
    });
    await expect(
      dispatchToMyNode({ taskId: TASK_ID }, SESSION_ID, deps),
    ).rejects.toThrow("不是可解析的业务用户");
    expect(deps.trigger).not.toHaveBeenCalled();
  });
});
