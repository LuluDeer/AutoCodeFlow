import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeQuotaLayerController } from "../employee-quota-layer.controller";
import { EmployeeQuotaLayerService } from "../quota-layers.service";

describe("EmployeeQuotaLayerController（Phase 2 §3）", () => {
  const service = {
    list: jest.fn(),
    upsert: jest.fn(),
    remove: jest.fn(),
  };
  const controller = new EmployeeQuotaLayerController(
    service as unknown as EmployeeQuotaLayerService,
  );

  beforeEach(() => jest.clearAllMocks());

  it("路由与鉴权：类级 ADMIN，三个 handler 路径/方法正确", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EmployeeQuotaLayerController),
    ).toBe("employee-quota-layers");
    expect(
      Reflect.getMetadata(ROLES_KEY, EmployeeQuotaLayerController),
    ).toEqual([UserRole.ADMIN]);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeQuotaLayerController.prototype.list,
      ),
    ).toBe("/");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EmployeeQuotaLayerController.prototype.list,
      ),
    ).toBe(RequestMethod.GET);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeQuotaLayerController.prototype.upsert,
      ),
    ).toBe(":scope/:scopeId");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EmployeeQuotaLayerController.prototype.upsert,
      ),
    ).toBe(RequestMethod.PUT);
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EmployeeQuotaLayerController.prototype.remove,
      ),
    ).toBe(RequestMethod.DELETE);
  });

  it("GET / PUT / DELETE 委托 service（PUT 透传 scope/scopeId/body）", async () => {
    const listResult = { data: [], total: 0, page: 1, pageSize: 20 };
    const upsertResult = {
      id: "l-1",
      scope: "user",
      scopeId: "42",
      rules: { dailyRuns: 1, monthlyRuns: null, maxActive: null },
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
    };
    service.list.mockResolvedValue(listResult);
    service.upsert.mockResolvedValue(upsertResult);
    service.remove.mockResolvedValue(undefined);

    const query = { page: 1, pageSize: 20 };
    await expect(controller.list(query as any)).resolves.toBe(listResult);
    expect(service.list).toHaveBeenCalledWith(query);

    const body = { dailyRuns: 1 };
    await expect(controller.upsert("user", "42", body as any)).resolves.toBe(
      upsertResult,
    );
    expect(service.upsert).toHaveBeenCalledWith("user", "42", body);

    await expect(controller.remove("user", "42")).resolves.toBeUndefined();
    expect(service.remove).toHaveBeenCalledWith("user", "42");
  });

  it("403：RolesGuard 拒绝非 ADMIN；400：service 的层配置错误原样上抛", async () => {
    const guard = new RolesGuard(new Reflector());
    const context = (role: string) =>
      ({
        getHandler: () => EmployeeQuotaLayerController.prototype.list,
        getClass: () => EmployeeQuotaLayerController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as any;
    expect(guard.canActivate(context("user"))).toBe(false);
    expect(guard.canActivate(context("admin"))).toBe(true);

    service.upsert.mockRejectedValueOnce(
      new AppError(ErrorCode.EMPLOYEE_QUOTA_LAYER_INVALID, {
        reason: "bad scope",
      }),
    );
    await expect(
      controller.upsert("team", "42", {} as any),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_QUOTA_LAYER_INVALID" });
  });
});
