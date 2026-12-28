/**
 * W39-1 · 记忆治理面收权（第 2 级：真装饰器元数据 + 真 RolesGuard，假 transport）。
 *
 * 覆盖面：
 *  ① 类级 @Roles(UserRole.ADMIN) 落在两个治理控制器上——读端点也要，只要留一个
 *    「仅登录」的读端点，「任何登录用户可读任意员工记忆正文」就依然成立；
 *  ② handler 级**不得**有自己那份 @Roles（含空 @Roles()）：RolesGuard 走
 *    `getAllAndOverride([handler, class])`，一个空数组就能静默把类级 ADMIN 关掉；
 *  ③ handler 级不得有 @WriteGuard：`route-authz-matrix` 判据 (2) 判红「角色门控与
 *    写声明共存」；本 spec 先在本文件里把这条盯住，跑矩阵脚本前就能发现；
 *  ④ 路由清单固定（11 + 2），新增端点必须同时更新本文件，避免悄悄长出无门控路由；
 *  ⑤ RolesGuard 行为：ADMIN 过、普通用户 403、无 req.user 拒绝；且对**没有**
 *    @Roles 的控制器不误伤（守卫是全局注册的）。
 *  ⑥ 反向保护：RolesGuard 必须仍以 APP_GUARD 全局注册——否则 @Roles 只是注释。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExecutionContext } from "@nestjs/common";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { UserRole } from "../../users/entities/user.entity";
import { MemoryConsolidateController } from "../memory-consolidate.controller";
import { MemoryGovernanceController } from "../memory-governance.controller";

const ADMIN = UserRole.ADMIN;

/** [类, 期望的「方法 路径」清单] —— 清单变了就必须动本文件。 */
const SURFACES: [new (...args: never[]) => object, string[]][] = [
  [
    MemoryGovernanceController,
    [
      "GET stats",
      "GET pending",
      "POST auto-score",
      "GET conflicts",
      "POST merge",
      "POST :id/archive",
      "POST :id/restore",
      "POST :id/submit-review",
      "POST :id/approve-review",
      "POST :id/reject-review",
      "GET memories",
    ],
  ],
  [
    MemoryConsolidateController,
    [
      "POST run",
      "GET status",
      "GET revisions",
      "GET revisions/:id/diff",
      "POST revisions/:id/rollback",
    ],
  ],
];

const METHOD_NAMES: Record<number, string> = {
  [RequestMethod.GET]: "GET",
  [RequestMethod.POST]: "POST",
};

type Handler = (...args: never[]) => unknown;

/** prototype 上的路由 handler（数据属性且值为函数）。 */
function routeHandlers(ctor: new (...args: never[]) => object): Handler[] {
  const proto = ctor.prototype as Record<string, unknown>;
  const out: Handler[] = [];
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === "constructor") continue;
    const value = Object.getOwnPropertyDescriptor(proto, name)?.value;
    if (typeof value === "function") out.push(value as Handler);
  }
  return out;
}

function makeContext(
  ctor: new (...args: never[]) => object,
  handler: Handler,
  user?: { role?: string },
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => ctor,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

/** 找一个控制器里指定名字的 handler（找不到就让测试红，别静默跳过）。 */
function handlerOf(
  ctor: new (...args: never[]) => object,
  name: string,
): Handler {
  const handler = (ctor.prototype as Record<string, unknown>)[name];
  expect(typeof handler).toBe("function");
  return handler as Handler;
}

describe("类级 @Roles(UserRole.ADMIN)", () => {
  it.each(SURFACES)("%p 的类级元数据恰好是 [admin]", (ctor) => {
    expect(Reflect.getMetadata(ROLES_KEY, ctor)).toEqual([ADMIN]);
  });

  it.each(SURFACES)(
    "%p 的每个 handler 都不覆写 @Roles（空数组等于开闸）",
    (ctor) => {
      for (const handler of routeHandlers(ctor)) {
        // getOwnMetadata：只看 handler 自己那份，class 级不算。
        expect(Reflect.getOwnMetadata(ROLES_KEY, handler)).toBeUndefined();
      }
    },
  );

  it.each(SURFACES)(
    "%p 的 handler 都不挂 @WriteGuard（判据 (2) 不共存）",
    (ctor) => {
      for (const handler of routeHandlers(ctor)) {
        expect(
          Reflect.getOwnMetadata(WRITE_GUARD_KEY, handler),
        ).toBeUndefined();
      }
    },
  );
});

describe("路由清单与门控覆盖", () => {
  it.each(SURFACES)("%p 的路由清单与门控清单一致", (ctor, expected) => {
    const actual: string[] = [];
    for (const handler of routeHandlers(ctor)) {
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as number;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
      if (method === undefined) continue; // 非路由方法
      actual.push(`${METHOD_NAMES[method] ?? String(method)} ${path}`);
    }
    expect(actual.sort()).toEqual([...expected].sort());
  });

  it.each(SURFACES)(
    "%p 的每条路由在 getAllAndOverride 语义下都是 ADMIN（含读端点）",
    (ctor) => {
      for (const handler of routeHandlers(ctor)) {
        if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined)
          continue;
        const effective = new Reflector().getAllAndOverride<UserRole[]>(
          ROLES_KEY,
          [handler, ctor],
        );
        expect(effective).toEqual([ADMIN]);
      }
    },
  );
});

describe("RolesGuard 行为（真守卫 · 假 transport）", () => {
  const guard = new RolesGuard(new Reflector());

  it("ADMIN 过读端点", () => {
    const ctx = makeContext(
      MemoryGovernanceController,
      handlerOf(MemoryGovernanceController, "listMemories"),
      { role: UserRole.ADMIN },
    );
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("普通用户读端点 403（读面也收口了）", () => {
    for (const name of [
      "listMemories",
      "getStats",
      "listPending",
      "listConflicts",
    ]) {
      const ctx = makeContext(
        MemoryGovernanceController,
        handlerOf(MemoryGovernanceController, name),
        { role: UserRole.USER },
      );
      expect(guard.canActivate(ctx)).toBe(false);
    }
  });

  it("普通用户写端点 403", () => {
    for (const name of [
      "merge",
      "archive",
      "restore",
      "submitReview",
      "approveReview",
      "rejectReview",
      "autoScore",
    ]) {
      const ctx = makeContext(
        MemoryGovernanceController,
        handlerOf(MemoryGovernanceController, name),
        { role: UserRole.USER },
      );
      expect(guard.canActivate(ctx)).toBe(false);
    }
  });

  it("ADMIN 过写端点；consolidate 的 run/status 同样只认 ADMIN", () => {
    const adminCtx = makeContext(
      MemoryGovernanceController,
      handlerOf(MemoryGovernanceController, "merge"),
      { role: UserRole.ADMIN },
    );
    expect(guard.canActivate(adminCtx)).toBe(true);

    for (const name of [
      "run",
      "getStatus",
      "listRevisions",
      "getRevisionDiff",
      "rollbackRevision",
    ]) {
      const admin = makeContext(
        MemoryConsolidateController,
        handlerOf(MemoryConsolidateController, name),
        { role: UserRole.ADMIN },
      );
      const user = makeContext(
        MemoryConsolidateController,
        handlerOf(MemoryConsolidateController, name),
        { role: UserRole.USER },
      );
      expect(guard.canActivate(admin)).toBe(true);
      expect(guard.canActivate(user)).toBe(false);
    }
  });

  it("没有 req.user 一律拒绝", () => {
    const ctx = makeContext(
      MemoryGovernanceController,
      handlerOf(MemoryGovernanceController, "listMemories"),
    );
    expect(guard.canActivate(ctx)).toBe(false);
  });

  it("对没有任何 @Roles 的控制器不误伤（守卫是全局注册的）", () => {
    class PlainController {
      handler(): void {}
    }
    const ctx = makeContext(
      PlainController as unknown as new (...args: never[]) => object,
      PlainController.prototype.handler,
      { role: UserRole.USER },
    );
    expect(guard.canActivate(ctx)).toBe(true);
  });
});

describe("反向保护：@Roles 不是装饰性注释", () => {
  it("RolesGuard 仍以 APP_GUARD 全局注册（拆掉它等同于把治理面重新公开）", () => {
    const source = readFileSync(
      join(__dirname, "../../../app.module.ts"),
      "utf-8",
    );
    expect(source).toMatch(/provide:\s*APP_GUARD,\s*useClass:\s*RolesGuard/);
  });
});
