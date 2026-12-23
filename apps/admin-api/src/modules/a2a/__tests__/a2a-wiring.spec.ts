/**
 * A2A 模块**接线**回归锁（静态级，不 boot Nest）。
 *
 * 为什么值得单独钉：A2A 复用别的模块的 provider（工位会话派发、工作项状态机、
 * 会话读取/中止）。这些 provider 一旦从 `exports` 里被摘掉，A2A 会在**启动期**
 * 才 DI 失败——或者更糟，某个服务靠 `@Optional()` 静默降级成 fail-closed 的 401。
 * 本 spec 把「谁必须 export 给谁」写成断言，改动时立刻可见。
 */
import { AgentModule } from "../../agent/agent.module";
import { EmployeeModule } from "../../employee/employee.module";
import { UsersModule } from "../../users/users.module";
import { A2aAuthGuard } from "../a2a-auth.guard";
import { A2aCardService } from "../a2a-card.service";
import { A2aDiscoveryController } from "../a2a-discovery.controller";
import { A2aEmployeeAccessService } from "../a2a-employee-access.service";
import { A2aTaskController } from "../a2a-task.controller";
import { A2aTaskService } from "../a2a-task.service";
import { A2aModule } from "../a2a.module";

function meta(key: string, target: unknown): unknown[] {
  const value = Reflect.getMetadata(key, target as object);
  return Array.isArray(value) ? (value as unknown[]) : [];
}

/** 从导出列表里取出类名（`forwardRef` 包裹时也解出来）。 */
function names(list: unknown[]): string[] {
  return list
    .map((item) =>
      typeof item === "function" ? (item as { name: string }).name : "",
    )
    .filter((name) => name.length > 0);
}

describe("a2a.module · 接线", () => {
  it("本模块自带 4 个 provider 与 2 个控制器", () => {
    expect(names(meta("providers", A2aModule))).toEqual(
      expect.arrayContaining([
        A2aAuthGuard.name,
        A2aEmployeeAccessService.name,
        A2aCardService.name,
        A2aTaskService.name,
      ]),
    );
    expect(names(meta("controllers", A2aModule))).toEqual(
      expect.arrayContaining([
        A2aTaskController.name,
        A2aDiscoveryController.name,
      ]),
    );
  });

  it("依赖的三方模块确实 export 了被注入的 provider", () => {
    // 工位派发 + 工作项冻结状态机
    expect(names(meta("exports", EmployeeModule))).toEqual(
      expect.arrayContaining(["EmployeeDeskService", "WorkItemService"]),
    );
    // 会话读取与既有中止（取消路径复用同一个 requestAbort）
    expect(names(meta("exports", AgentModule))).toEqual(
      expect.arrayContaining([
        "AgentSessionService",
        "AgentEventStreamService",
      ]),
    );
    // 把 API Key 属主升级成「人面主体」的读面
    expect(names(meta("exports", UsersModule))).toEqual(
      expect.arrayContaining(["UsersService"]),
    );
  });
});
