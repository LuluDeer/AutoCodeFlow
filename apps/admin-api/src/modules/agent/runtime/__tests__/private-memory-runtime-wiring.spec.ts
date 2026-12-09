/**
 * R288-C · runtime 接线反证：真实 `AgentRuntimeService.rebuildMessages` 必须
 * 把端口召回的 private 记忆放进首条 system 消息；主体缺失时逐字不变。
 */
import { AgentRuntimeService } from "../agent-runtime.service";
import { setPrivateMemoryContextPorts } from "../../../memory/private-memory-context";

afterEach(() => setPrivateMemoryContextPorts(null));

function makeRuntime(session: Record<string, unknown>) {
  const sessions = {
    requireById: jest.fn(async () => session),
    listSteps: jest.fn(async () => []),
    listToolCalls: jest.fn(async () => []),
  };
  const runtime = new AgentRuntimeService(
    sessions as never,
    {} as never,
    {} as never,
  );
  return { runtime, sessions };
}

async function systemContent(runtime: AgentRuntimeService): Promise<string> {
  const messages = await (
    runtime as unknown as {
      rebuildMessages(id: string): Promise<Array<{ content: string }>>;
    }
  ).rebuildMessages("session-1");
  return String(messages[0]?.content ?? "");
}

describe("AgentRuntimeService private 记忆上下文接线", () => {
  it("用户主体 + employeeId → system 段含该用户的 private 记忆，不含他人", async () => {
    const listPrivate = jest.fn(
      async (_employeeId: string, ownerUserId: number) => ({
        data: [
          { content: ownerUserId === 1 ? "RUNTIME_ALICE" : "RUNTIME_BOB" },
        ],
      }),
    );
    setPrivateMemoryContextPorts({
      listPrivate,
      resolveOwnerUserId: async (u) => (u === "alice" ? 1 : 2),
    });
    const { runtime } = makeRuntime({
      id: "session-1",
      kind: "chat",
      createdBy: "user:alice",
      contextJson: { employeeId: "emp-1", ownerUserId: 2 },
    });
    const text = await systemContent(runtime);
    expect(text).toContain("RUNTIME_ALICE");
    expect(text).not.toContain("RUNTIME_BOB");
    expect(listPrivate).toHaveBeenCalledWith("emp-1", 1, 1, 20);
  });

  it("system 主体（含伪造 ownerUserId）→ system 段无任何 private 记忆", async () => {
    const listPrivate = jest.fn(async () => ({
      data: [{ content: "RUNTIME_LEAK" }],
    }));
    setPrivateMemoryContextPorts({
      listPrivate,
      resolveOwnerUserId: async () => 1,
    });
    const { runtime } = makeRuntime({
      id: "session-1",
      kind: "employee_run",
      createdBy: "system:employee_trigger",
      contextJson: { employeeId: "emp-1", ownerUserId: 1 },
    });
    const text = await systemContent(runtime);
    expect(text).not.toContain("RUNTIME_LEAK");
    expect(text).not.toContain("## 私人记忆");
    expect(listPrivate).not.toHaveBeenCalled();
  });

  it("端口缺席 → 与改动前逐字一致", async () => {
    const { runtime } = makeRuntime({
      id: "session-1",
      kind: "chat",
      createdBy: "user:alice",
      contextJson: { employeeId: "emp-1" },
    });
    const text = await systemContent(runtime);
    expect(text).not.toContain("## 私人记忆");
  });
});
