import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../../users/entities/user.entity";
import { BusinessObjectController } from "../business-object.controller";
import { WorkItemController } from "../work-item.controller";

/**
 * P2-A 控制器鉴权/参数契约（AGENTS §4.4 第 2 级）。
 *
 * 冻结口径（lead 裁决）：类级 `JwtAuthGuard` + `@Roles(ADMIN)`，写面**不叠加**
 * `@WriteGuard`（route-authz-matrix / write-guard-coverage 禁止共存）。
 * 路径参数一律 `ParseUuidShapePipe`。
 */
function metadataOf(
  ctor: object,
  property: string,
  key: string,
): Record<string, any> {
  return (
    (Reflect.getMetadata(key, ctor, property) as Record<string, any>) ?? {}
  );
}

describe("P2-A controllers", () => {
  it("类级鉴权：JwtAuthGuard + @Roles(ADMIN)，且 @Controller() 绝对路径", () => {
    for (const ctor of [BusinessObjectController, WorkItemController]) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, ctor) as Array<{
        name: string;
      }>;
      expect(guards.map((g) => g.name)).toContain(JwtAuthGuard.name);
      expect(Reflect.getMetadata(ROLES_KEY, ctor)).toEqual([UserRole.ADMIN]);
      // @Controller() 无参时 Nest 存的是 "/"（与 employee-decision 同款）。
      expect(Reflect.getMetadata(PATH_METADATA, ctor)).toBe("/");
    }
  });

  it("写面不挂 @WriteGuard（与仓库守卫的禁止共存一致）", () => {
    for (const ctor of [BusinessObjectController, WorkItemController]) {
      for (const property of [
        "create",
        "update",
        "transition",
        "setBudgetReservation",
      ]) {
        if (typeof (ctor as any).prototype[property] !== "function") continue;
        expect(
          Reflect.getMetadata(
            WRITE_GUARD_KEY,
            (ctor as any).prototype[property],
          ),
        ).toBeUndefined();
      }
    }
  });

  it("端点路径与方法：业务对象 4 条 + 工作项 5 条", () => {
    const routes = (ctor: object, methods: Array<[string, RequestMethod]>) =>
      methods.map(([property, method]) => {
        const handler = (ctor as any).prototype[property];
        const actualMethod = Reflect.getMetadata(METHOD_METADATA, handler);
        expect(actualMethod).toBe(method);
        return {
          property,
          path: Reflect.getMetadata(PATH_METADATA, handler),
          method: actualMethod,
        };
      });

    expect(
      routes(BusinessObjectController, [
        ["create", RequestMethod.POST],
        ["list", RequestMethod.GET],
        ["get", RequestMethod.GET],
        ["update", RequestMethod.PATCH],
      ]),
    ).toEqual([
      {
        property: "create",
        path: "business-objects",
        method: RequestMethod.POST,
      },
      { property: "list", path: "business-objects", method: RequestMethod.GET },
      {
        property: "get",
        path: "business-objects/:id",
        method: RequestMethod.GET,
      },
      {
        property: "update",
        path: "business-objects/:id",
        method: RequestMethod.PATCH,
      },
    ]);

    expect(
      routes(WorkItemController, [
        ["create", RequestMethod.POST],
        ["list", RequestMethod.GET],
        ["get", RequestMethod.GET],
        ["transition", RequestMethod.POST],
        ["setBudgetReservation", RequestMethod.POST],
      ]),
    ).toEqual([
      {
        property: "create",
        path: "employee-work-items",
        method: RequestMethod.POST,
      },
      {
        property: "list",
        path: "employee-work-items",
        method: RequestMethod.GET,
      },
      {
        property: "get",
        path: "employee-work-items/:id",
        method: RequestMethod.GET,
      },
      {
        property: "transition",
        path: "employee-work-items/:id/transition",
        method: RequestMethod.POST,
      },
      {
        property: "setBudgetReservation",
        path: "employee-work-items/:id/budget-reservation",
        method: RequestMethod.POST,
      },
    ]);
  });

  it("路径 :id 参数使用 ParseUuidShapePipe", () => {
    for (const [ctor, property] of [
      [BusinessObjectController, "get"],
      [BusinessObjectController, "update"],
      [WorkItemController, "get"],
      [WorkItemController, "transition"],
      [WorkItemController, "setBudgetReservation"],
    ] as const) {
      const args = metadataOf(ctor, property, ROUTE_ARGS_METADATA);
      const pipes = Object.values(args).flatMap((arg: any) => arg.pipes ?? []);
      expect(pipes).toContain(ParseUuidShapePipe);
    }
  });

  it("工作项创建：deduped=true → HTTP 200；false → 不覆写默认 201", async () => {
    const row = { id: "wi-1", state: "created" } as any;
    const workItems = {
      create: jest
        .fn()
        .mockResolvedValueOnce({ deduped: true, row })
        .mockResolvedValueOnce({ deduped: false, row }),
    };
    const controller = new WorkItemController(workItems as never);
    const res = { status: jest.fn() };

    const deduped = await controller.create(
      { employeeId: "e", businessObjectId: "o" } as never,
      res as never,
    );
    expect(deduped.deduped).toBe(true);
    expect(res.status).toHaveBeenCalledWith(200);

    await controller.create(
      { employeeId: "e", businessObjectId: "o" } as never,
      res as never,
    );
    expect(res.status).toHaveBeenCalledTimes(1);
  });

  it("薄 controller：直接委托 service（不做业务判断）", async () => {
    const objects = {
      create: jest.fn(async () => ({ id: "o1" })),
      list: jest.fn(async () => ({
        data: [],
        total: 0,
        page: 1,
        pageSize: 20,
      })),
      get: jest.fn(async () => ({ id: "o1" })),
      update: jest.fn(async () => ({ id: "o1", version: 2 })),
    };
    const bo = new BusinessObjectController(objects as never);
    await bo.create({} as never);
    await bo.list({} as never);
    await bo.get("o1");
    await bo.update("o1", { expectedVersion: 1 } as never);
    expect(objects.create).toHaveBeenCalledTimes(1);
    expect(objects.list).toHaveBeenCalledTimes(1);
    expect(objects.get).toHaveBeenCalledWith("o1");
    expect(objects.update).toHaveBeenCalledWith("o1", { expectedVersion: 1 });

    const workItems = {
      create: jest.fn(),
      list: jest.fn(async () => ({
        data: [],
        total: 0,
        page: 1,
        pageSize: 20,
      })),
      get: jest.fn(async () => ({ id: "wi-1" })),
      transition: jest.fn(async () => ({ id: "wi-1", state: "running" })),
      setBudgetReservation: jest.fn(async () => ({ id: "wi-1" })),
    };
    const wi = new WorkItemController(workItems as never);
    await wi.list({} as never);
    await wi.get("wi-1");
    await wi.transition("wi-1", { to: "running" } as never);
    await wi.setBudgetReservation("wi-1", { allocationId: null } as never);
    expect(workItems.list).toHaveBeenCalledTimes(1);
    expect(workItems.get).toHaveBeenCalledWith("wi-1");
    expect(workItems.transition).toHaveBeenCalledWith("wi-1", {
      to: "running",
    });
    expect(workItems.setBudgetReservation).toHaveBeenCalledWith("wi-1", null);
  });
});
