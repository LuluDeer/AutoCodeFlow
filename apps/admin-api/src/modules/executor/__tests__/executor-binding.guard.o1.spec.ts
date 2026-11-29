import { ExecutionContext, NotFoundException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { AppDeploymentController } from "../../application/app-deployment.controller";
import {
  EXECUTOR_OWNERSHIP_RESOURCE_KEY,
  ExecutorOwnershipGuard,
} from "../executor-binding.guard";

const EXECUTOR_ID = "11111111-1111-4111-8111-111111111111";
const DEPLOYMENT_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = 7;

const legacyHandler = () => undefined;

/** 4 个设备侧写端点的真实 handler —— 同时验证 decorator 挂载与 guard 行为。 */
const ENDPOINTS = [
  {
    name: "deploy",
    method: AppDeploymentController.prototype.deploy,
    params: { appId: "app-1" },
    body: { executorId: EXECUTOR_ID },
  },
  {
    name: "upgrade",
    method: AppDeploymentController.prototype.upgrade,
    params: { id: DEPLOYMENT_ID },
    body: undefined,
  },
  {
    name: "stop",
    method: AppDeploymentController.prototype.stop,
    params: { id: DEPLOYMENT_ID },
    body: undefined,
  },
  {
    name: "remove",
    method: AppDeploymentController.prototype.remove,
    params: { id: DEPLOYMENT_ID },
    body: undefined,
  },
] as const;

function ctx(
  params: Record<string, string | undefined>,
  user: any,
  handler: (...args: any[]) => unknown = legacyHandler,
  body?: { executorId?: string | null } | null,
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => AppDeploymentController,
    switchToHttp: () => ({ getRequest: () => ({ params, user, body }) }),
  } as unknown as ExecutionContext;
}

function makeGuard(
  opts: {
    bound?: boolean;
    rowFound?: boolean;
    deploymentExecutorId?: string | null;
    addressExecutorId?: string | null;
  } = {},
) {
  const {
    bound = true,
    rowFound = true,
    deploymentExecutorId = EXECUTOR_ID,
    addressExecutorId = EXECUTOR_ID,
  } = opts;
  const bindings = { isBound: jest.fn().mockResolvedValue(bound) };
  const executors = {
    findByAddress: jest
      .fn()
      .mockResolvedValue(addressExecutorId ? { id: addressExecutorId } : null),
  };
  const deployments = {
    findOne: jest
      .fn()
      .mockResolvedValue(
        rowFound
          ? { id: DEPLOYMENT_ID, executorId: deploymentExecutorId }
          : null,
      ),
  };
  const guard = new ExecutorOwnershipGuard(
    bindings as any,
    executors as any,
    deployments as any,
  );
  return { guard, bindings, executors, deployments };
}

const owner = { id: USER_ID, role: UserRole.USER };
const stranger = { id: 999, role: UserRole.USER };
const admin = { id: 1, role: UserRole.ADMIN };

describe("Round4 O1 · application endpoint ownership", () => {
  it.each(ENDPOINTS)(
    "$name 属主放行（deploymentId/body.executorId 反查后判绑定）",
    async (ep) => {
      const { guard, bindings, deployments, executors } = makeGuard();
      await expect(
        guard.canActivate(ctx(ep.params, owner, ep.method, ep.body)),
      ).resolves.toBe(true);
      expect(bindings.isBound).toHaveBeenCalledWith(USER_ID, EXECUTOR_ID);
      expect(executors.findByAddress).not.toHaveBeenCalled();
      if (ep.name === "deploy") {
        expect(deployments.findOne).not.toHaveBeenCalled();
      } else {
        expect(deployments.findOne).toHaveBeenCalledWith({
          where: { id: DEPLOYMENT_ID },
          select: { id: true, executorId: true },
        });
      }
    },
  );

  it.each(ENDPOINTS)("$name 非属主统一 404", async (ep) => {
    const { guard } = makeGuard({ bound: false });
    await expect(
      guard.canActivate(ctx(ep.params, stranger, ep.method, ep.body)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(ENDPOINTS)(
    "$name ADMIN 短路：不查绑定、不查部署行、不查地址",
    async (ep) => {
      const { guard, bindings, deployments, executors } = makeGuard({
        bound: false,
        rowFound: false,
      });
      await expect(
        guard.canActivate(ctx(ep.params, admin, ep.method, ep.body)),
      ).resolves.toBe(true);
      expect(bindings.isBound).not.toHaveBeenCalled();
      expect(deployments.findOne).not.toHaveBeenCalled();
      expect(executors.findByAddress).not.toHaveBeenCalled();
    },
  );

  it("params.deploymentId 显式命名时同样反查成功", async () => {
    const { guard, bindings, deployments } = makeGuard();
    await expect(
      guard.canActivate(
        ctx(
          { deploymentId: DEPLOYMENT_ID },
          owner,
          AppDeploymentController.prototype.stop,
        ),
      ),
    ).resolves.toBe(true);
    expect(deployments.findOne).toHaveBeenCalledWith({
      where: { id: DEPLOYMENT_ID },
      select: { id: true, executorId: true },
    });
    expect(bindings.isBound).toHaveBeenCalledWith(USER_ID, EXECUTOR_ID);
  });

  it("反查不到部署行时 404（不泄漏资源存在性）", async () => {
    const { guard, bindings } = makeGuard({ rowFound: false });
    await expect(
      guard.canActivate(
        ctx(
          { id: DEPLOYMENT_ID },
          owner,
          AppDeploymentController.prototype.upgrade,
        ),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(bindings.isBound).not.toHaveBeenCalled();
  });

  it("部署行 executorId 为 null 时 404", async () => {
    const { guard, bindings } = makeGuard({ deploymentExecutorId: null });
    await expect(
      guard.canActivate(
        ctx(
          { id: DEPLOYMENT_ID },
          owner,
          AppDeploymentController.prototype.remove,
        ),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(bindings.isBound).not.toHaveBeenCalled();
  });

  it("address 歧义定位保留：findByAddress 返回 null 时 404 且不判绑定（executor 场景）", async () => {
    const { guard, bindings, executors } = makeGuard({
      addressExecutorId: null,
    });
    await expect(
      guard.canActivate(ctx({ address: "127.0.0.1:9001" }, owner)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(executors.findByAddress).toHaveBeenCalledWith("127.0.0.1:9001");
    expect(bindings.isBound).not.toHaveBeenCalled();
  });

  it("executor 场景 params.id 仍按 executorId 直判（Round3 分支不动）", async () => {
    const { guard, bindings, deployments } = makeGuard();
    await expect(
      guard.canActivate(ctx({ id: EXECUTOR_ID }, owner)),
    ).resolves.toBe(true);
    expect(bindings.isBound).toHaveBeenCalledWith(USER_ID, EXECUTOR_ID);
    expect(deployments.findOne).not.toHaveBeenCalled();
  });

  it("4 端点均挂 JwtAuthGuard→ExecutorOwnershipGuard 且声明 deployment 场景/USER+ADMIN 角色", () => {
    const reflector = new Reflector();
    for (const ep of ENDPOINTS) {
      const guards = reflector.get<unknown[]>(GUARDS_METADATA, ep.method);
      expect(guards?.[0]).toBe(JwtAuthGuard);
      expect(guards?.[1]).toBe(ExecutorOwnershipGuard);
      expect(reflector.get(ROLES_KEY, ep.method)).toEqual([
        UserRole.USER,
        UserRole.ADMIN,
      ]);
      expect(reflector.get(EXECUTOR_OWNERSHIP_RESOURCE_KEY, ep.method)).toBe(
        "deployment",
      );
    }
  });
});
