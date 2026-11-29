import { ExecutionContext, NotFoundException } from "@nestjs/common";
import { ExecutorOwnershipGuard } from "../executor-binding.guard";

function context(params: Record<string, string | undefined>, user: any) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ params, user }),
    }),
  } as unknown as ExecutionContext;
}

const EXECUTOR_ID = "11111111-1111-4111-8111-111111111111";

describe("Round3 D2 · ExecutorOwnershipGuard", () => {
  function makeGuard(bound = true) {
    const bindings = { isBound: jest.fn().mockResolvedValue(bound) };
    const executors = {
      findByAddress: jest.fn().mockResolvedValue({ id: EXECUTOR_ID }),
    };
    return {
      guard: new ExecutorOwnershipGuard(bindings as any, executors as any),
      bindings,
      executors,
    };
  }

  it("ADMIN 直接放行：不查绑定也不查执行器", async () => {
    const { guard, bindings, executors } = makeGuard(false);
    await expect(
      guard.canActivate(context({ id: EXECUTOR_ID }, { id: 1, role: "admin" })),
    ).resolves.toBe(true);
    expect(bindings.isBound).not.toHaveBeenCalled();
    expect(executors.findByAddress).not.toHaveBeenCalled();
  });

  it("属主（params.id）放行", async () => {
    const { guard, bindings } = makeGuard(true);
    await expect(
      guard.canActivate(context({ id: EXECUTOR_ID }, { id: 7, role: "user" })),
    ).resolves.toBe(true);
    expect(bindings.isBound).toHaveBeenCalledWith(7, EXECUTOR_ID);
  });

  it("params.executorId 优先于 params.id", async () => {
    const { guard, bindings } = makeGuard(true);
    await guard.canActivate(
      context(
        { executorId: EXECUTOR_ID, id: "other-id" },
        { id: 7, role: "user" },
      ),
    );
    expect(bindings.isBound).toHaveBeenCalledWith(7, EXECUTOR_ID);
  });

  it("非属主统一 404（不泄漏资源存在性）", async () => {
    const { guard } = makeGuard(false);
    await expect(
      guard.canActivate(context({ id: EXECUTOR_ID }, { id: 9, role: "user" })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("address 参数经 ExecutorService.findByAddress 解析后判绑定", async () => {
    const { guard, bindings, executors } = makeGuard(true);
    await expect(
      guard.canActivate(
        context({ address: "127.0.0.1:9001" }, { id: 7, role: "user" }),
      ),
    ).resolves.toBe(true);
    expect(executors.findByAddress).toHaveBeenCalledWith("127.0.0.1:9001");
    expect(bindings.isBound).toHaveBeenCalledWith(7, EXECUTOR_ID);
  });

  it("无可用 executor 标识或用户身份时 404", async () => {
    const { guard } = makeGuard(true);
    await expect(
      guard.canActivate(context({}, { id: 7, role: "user" })),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      guard.canActivate(context({ id: EXECUTOR_ID }, null)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("API Key 主体用 userId 判定且不获得 ADMIN 绕过", async () => {
    const { guard, bindings } = makeGuard(true);
    await expect(
      guard.canActivate(
        context(
          { id: EXECUTOR_ID },
          { type: "apiKey", userId: 42, role: undefined },
        ),
      ),
    ).resolves.toBe(true);
    expect(bindings.isBound).toHaveBeenCalledWith(42, EXECUTOR_ID);
  });
});
