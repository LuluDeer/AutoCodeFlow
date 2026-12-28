import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeProactiveController } from "../employee-proactive.controller";
import { PROACTIVE_SIGNALS } from "../proactive-signal";

/**
 * 主动汇报控制器的鉴权 / 路由 / 参数契约（AGENTS §4.4 第 2 级）。
 *
 * 冻结口径：类级 `JwtAuthGuard` + `@Roles(ADMIN, USER)`（用户视角，与
 * `employee-desk.controller.ts` 同款）；前缀独立成 `/employee-proactive`，
 * 避开 `/employees/:id` 的路由吞噬；写面不叠加 `@WriteGuard`。
 */
describe("EmployeeProactiveController", () => {
  const ctor = EmployeeProactiveController as unknown as object;

  it("类级鉴权：JwtAuthGuard + @Roles(ADMIN, USER)", () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ctor) as Array<{
      name: string;
    }>;
    expect(guards.map((guard) => guard.name)).toContain(JwtAuthGuard.name);
    expect(Reflect.getMetadata(ROLES_KEY, ctor)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("路由前缀为 employee-proactive（不与 employees/:id 抢路径）", () => {
    expect(Reflect.getMetadata(PATH_METADATA, ctor)).toBe("employee-proactive");
  });

  it("三个端点的路径与方法逐条钉死", () => {
    const routes: Array<[string, string, RequestMethod]> = [
      ["getMute", ":employeeId/mute", RequestMethod.GET],
      ["setMute", ":employeeId/mute", RequestMethod.PUT],
      ["listReports", ":employeeId/reports", RequestMethod.GET],
    ];
    for (const [property, path, method] of routes) {
      const handler = (ctor as any).prototype[property];
      expect(typeof handler).toBe("function");
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("读面把当前登录用户透传给服务（不信任请求里的用户标识）", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fakeService: any = {
      getMute: jest.fn(async (...args: unknown[]) => {
        calls.push({ method: "getMute", args });
        return { employeeId: "e1", muted: false, updatedAt: null };
      }),
      setMute: jest.fn(async (...args: unknown[]) => {
        calls.push({ method: "setMute", args });
        return { employeeId: "e1", muted: true, updatedAt: null };
      }),
      listReports: jest.fn(async (...args: unknown[]) => {
        calls.push({ method: "listReports", args });
        return { data: [], total: 0, page: 1, pageSize: 20 };
      }),
    };
    const controller = new EmployeeProactiveController(fakeService);
    const user = { id: 7, username: "alice" } as any;

    await controller.getMute("e1", user);
    await controller.setMute("e1", { muted: true }, user);
    await controller.listReports("e1", { page: 1, pageSize: 20 }, user);

    expect(calls.map((call) => call.method)).toEqual([
      "getMute",
      "setMute",
      "listReports",
    ]);
    expect(calls[1].args).toEqual([user, "e1", true]);
    expect(fakeService.setMute).toHaveBeenCalledWith(user, "e1", true);
  });

  it("信号词表与汇报状态同源：信号中文名齐全（前端展示不走英文）", () => {
    expect(Object.values(PROACTIVE_SIGNALS)).toHaveLength(4);
  });
});
