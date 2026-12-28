/**
 * C10（Wave 32）· 路由门与**静态护栏**（队列读面放给员工的那三道闸）。
 *
 * 本文件钉的是「门」而不是「判定」：判定矩阵在
 * `runtime/__tests__/agent-queue-facts.service.spec.ts` 里逐格钉住。这里只回答：
 *  ① 三个全局队列读端点与新的 per-session `/queue` **真的**方法级放行 `ADMIN+USER`
 *     （类级 `@Roles(ADMIN)` 会覆盖缺席的方法级 metadata ⇒ 漏写等于员工继续 403）；
 *  ② 类级仍是 `ADMIN`：列表/导出/管理面**不**因本切片扩大读者；
 *  ③ `/queue` 与 `detail` 同形（路径参数过 `ParseUuidShapePipe`），且端点层**只做委托**——
 *     全局数字（`pendingJobs:` / `waitingCount:` / `oldestAgeMs:` / `probed:`）不许在
 *     端点里拼出来，收窄只能发生在 `AgentQueueFactsService`（那是唯一有归属信息的一层）。
 */
import { readFileSync } from "fs";
import { join } from "path";

import { PATH_METADATA, ROUTE_ARGS_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentController } from "../agent.controller";

const ADMIN_AND_USER = [UserRole.ADMIN, UserRole.USER];

describe("C10 · 队列读端点的权限门", () => {
  it.each([
    "backlogged",
    "inspectQueueStall",
    "inspectQueueIdle",
    "sessionQueueFacts",
  ] as const)("%s 方法级放行 ADMIN + USER", (method) => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentController.prototype[method]),
    ).toEqual(ADMIN_AND_USER);
  });

  it("类级仍 ADMIN-only；队列事实与本人会话导出放行 ADMIN+USER，列表保持 ADMIN-only", () => {
    expect(Reflect.getMetadata(ROLES_KEY, AgentController)).toEqual([
      UserRole.ADMIN,
    ]);
    // 列表仍是 ADMIN-only；导出与队列事实已由 dccd902d5c / 队列事实切片
    // 在方法级放行 ADMIN+USER，且各自带归属校验（assertAgentSessionAccess）。
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentController.prototype.list),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentController.prototype.exportSession),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        AgentController.prototype.sessionQueueFacts,
      ),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("/queue 的路径与 detail 同族，且路径参数过 UUID 形状校验", () => {
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        AgentController.prototype.sessionQueueFacts,
      ),
    ).toBe("sessions/:id/queue");
    // `ROUTE_ARGS_METADATA` 的 `pipes` 是**嵌套**数组（`@Param("id", Pipe)` 的管道
    // 收在 `pipes: [[...]]` 里）⇒ 逐参数找 `id` 那一条再比对。
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      AgentController,
      "sessionQueueFacts",
    ) as Record<string, { data?: unknown; pipes?: { name?: string }[] }>;
    const idArg = Object.values(args).find((arg) => arg.data === "id");
    // `pipes` 就是「该参数上挂的管道列表」⇒ 按**类名**比对（跨模块实例的函数
    // 引用在 jest 深等里不可靠，而这里要钉的是「有没有挂上 UUID 形状校验」）。
    expect(idArg?.pipes?.map((pipe) => pipe.name)).toEqual([
      ParseUuidShapePipe.name,
    ]);
  });
});

describe("C10 · 静态护栏（端点层不许出现全局数字）", () => {
  const source = readFileSync(
    join(__dirname, "..", "agent.controller.ts"),
    "utf8",
  );

  it("四个端点都只委托给 AgentQueueFactsService（收窄有且只有一处）", () => {
    for (const call of [
      "this.queueFacts.backlogForViewer(user)",
      "this.queueFacts.stallForViewer(user)",
      "this.queueFacts.idleForViewer(user)",
      "this.queueFacts.sessionFacts(user, id)",
    ]) {
      expect(source).toContain(call);
    }
    // 旧实现（直接回全量报告）必须已经消失：否则「收窄」会在 ADMIN 分支之外漏一道口子。
    expect(source).not.toContain("this.backlog.findBacklogged");
  });

  it("端点层不出现任何全局计数字段（否则员工会拿到别人的量）", () => {
    for (const key of [
      "pendingJobs:",
      "waitingCount:",
      "oldestAgeMs:",
      "probed:",
    ]) {
      expect(source).not.toContain(key);
    }
  });
});
