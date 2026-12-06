/**
 * N-03 覆盖率棘轮：`SopController`（ADMIN 管理面）定向补测。
 *
 * 此前该文件 **0% 覆盖**（15 个函数全未执行）。挑它不是因为它薄，而是因为
 * 管理面的**发布权 = 间接的指令注入权**（04 §4.3）——SOP 会成为执行器 Agent 的
 * 执行依据，所以这里的每条分支都值得钉住：
 *
 *  ① **跨工单答复防线**：`humanReply` 必须先确认澄清属于该指派，否则
 *     一个 ADMIN 拿着 A 工单的 id 就能答复 B 工单的澄清（跨工单串答复）。
 *  ② **指派目标解析**：`executorId` 与 `executorAddress` 二选一——地址查不到
 *     必须**如实拒绝**（404 Not Found），不能退化成"没有目标也照派"；
 *     两者都缺也必须拒绝（此前这类"默认随便挑一台"是派发面最常见的错误来源）。
 *  ③ **编辑走工作副本语义**：`PATCH` 不得直接改 SOP 实体，而要经 `draft()`
 *     把标题/正文重写进工作副本——真身在不可变版本快照里；
 *     且 `title` 缺省时必须沿用原值（不能写成 undefined 清空标题）。
 *  ④ **媒体下载的响应头**：Content-Length 必须来自真实对象大小、文件名必须
 *     经 encodeURIComponent（未编码的中文/引号文件名会破坏 Content-Disposition
 *     头，甚至注入额外头）。
 *  ⑤ 查询参数是**字符串**（HTTP 层），必须转成数字后才交给 service——直接把
 *     字符串喂进分页会让 `(page-1)*pageSize` 变成字符串拼接。
 */
import {
  ForbiddenException,
  ValidationPipe,
  BadRequestException,
  NotFoundException,
} from "@nestjs/common";

import { SopController, DraftSopDto, UpdateSopDto } from "../sop.controller";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { Reflector } from "@nestjs/core";
import { UserRole } from "../../users/entities/user.entity";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";

type Any = Record<string, any>;

function harness() {
  const calls: Any = {};
  const sops = {
    update: jest.fn(async () => ({ affected: 1 })),
    list: jest.fn(async (o: Any) => {
      calls.list = o;
      return { items: [], total: 0 };
    }),
    getAssignment: jest.fn(async (id: string) => {
      calls.getAssignment = id;
      return {
        assignment: { id, targetExecutorId: "exec-1" },
        clarifications: [{ id: "c-1" }, { id: "c-2" }],
      };
    }),
    replyClarification: jest.fn(async (o: Any) => {
      calls.reply = o;
      return { ok: true };
    }),
    getSop: jest.fn(async (id: string) => ({
      id,
      slug: "daily-report",
      title: "日报",
      createdBy: "user:owner-9",
    })),
    getBySlug: jest.fn(async (slug: string) => ({
      id: `sop-by-${slug}`,
      slug,
      title: "日报",
      createdBy: "user:owner-9",
    })),
    draft: jest.fn(async (o: Any) => {
      calls.draft = o;
      return o;
    }),
    publish: jest.fn(async (o: Any) => {
      calls.publish = o;
      return o;
    }),
    assign: jest.fn(async (o: Any) => {
      calls.assign = o;
      return o;
    }),
    listVersions: jest.fn(async (id: string) => [
      { sopId: id, version: "1.0.0" },
    ]),
    listAssignments: jest.fn(async (id: string) => [{ id: "a-1", sopId: id }]),
  };
  const media = {
    requireById: jest.fn(async (id: string) => ({
      id,
      storagePath: `/tmp/${id}`,
    })),
    openStream: jest.fn(() => ({
      stream: { pipe: jest.fn((res: Any) => res.end()) },
      size: 12345,
      mime: "video/mp4",
      name: '澄清 录屏 "final".mp4',
    })),
    listByAssignment: jest.fn(async (id: string) => [
      { id: "m-1", assignmentId: id },
    ]),
  };
  const executors = {
    listSopCapableExecutors: jest.fn(async () => [{ id: "exec-1" }]),
    findByAddress: jest.fn(async (address: string) =>
      address === "office-pc-07:8002" ? { id: "exec-by-addr" } : null,
    ),
  };

  const controller = new SopController(
    sops as never,
    media as never,
    executors as never,
  );
  return { controller, sops, media, executors, calls };
}

/** 造一个够用的 express Response 假体（只记头与 end）。 */
function fakeRes() {
  const headers: Record<string, string> = {};
  return {
    headers,
    ended: false,
    setHeader: jest.fn((k: string, v: string) => {
      headers[k] = v;
    }),
    end: jest.fn(function (this: Any) {
      this.ended = true;
    }),
  };
}

describe("SopController —— 列表与查询参数转换", () => {
  it("page/pageSize 从 query 字符串转数字（不转会让分页算成字符串拼接）", async () => {
    const h = harness();
    await h.controller.list("published", "3", "50");
    expect(h.calls.list).toEqual({
      status: "published",
      page: 3,
      pageSize: 50,
    });
    expect(typeof h.calls.list.page).toBe("number");
  });

  it("缺省 query 传 undefined（而非 NaN/空串）——分页钳位由 service 兜底", async () => {
    const h = harness();
    await h.controller.list();
    expect(h.calls.list).toEqual({
      status: undefined,
      page: undefined,
      pageSize: undefined,
    });
  });
});

describe("SopController —— 人工答复的跨工单防线", () => {
  const user = { id: "admin-1" };

  it("澄清属于该指派 → 放行，且 replyBy 记 user:<id>（可审计到人）", async () => {
    const h = harness();
    await h.controller.humanReply(
      "a-1",
      "c-1",
      { resolution: "answered", answer: "ok" } as never,
      user,
    );
    expect(h.calls.reply).toMatchObject({
      clarificationId: "c-1",
      resolution: "answered",
      answer: "ok",
      replyBy: "user:admin-1",
    });
  });

  it("澄清**不属于**该指派 → Forbidden（不得跨工单串答复）", async () => {
    const h = harness();
    await expect(
      h.controller.humanReply(
        "a-1",
        "c-from-other-assignment",
        { resolution: "answered", answer: "x" } as never,
        user,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // 关键：拒绝必须发生在写之前——未命中就绝不能调 replyClarification
    expect(h.sops.replyClarification).not.toHaveBeenCalled();
  });

  it("修订载荷（sop_amended）原样透传给 service（校验在服务层，控制器不预判）", async () => {
    const h = harness();
    await h.controller.humanReply(
      "a-1",
      "c-2",
      {
        resolution: "sop_amended",
        answer: "已修订",
        amendedFrontMatterYaml: "capabilities: [filesystem]",
        amendedBodyMarkdown: "新正文",
        changelog: "补一步",
      } as never,
      user,
    );
    expect(h.calls.reply).toMatchObject({
      resolution: "sop_amended",
      amendedFrontMatterYaml: "capabilities: [filesystem]",
      amendedBodyMarkdown: "新正文",
      changelog: "补一步",
    });
  });

  it.each(["cancelled", "completed"] as const)(
    "R289：指派已为 %s → 拒答并抛 400 SOP_ASSIGNMENT_TERMINAL（不调 replyClarification）",
    async (status) => {
      const h = harness();
      h.sops.getAssignment.mockResolvedValueOnce({
        assignment: { id: "a-1", targetExecutorId: "exec-1", status },
        clarifications: [{ id: "c-1" }],
      } as never);
      await expect(
        h.controller.humanReply(
          "a-1",
          "c-1",
          { resolution: "answered", answer: "late reply" } as never,
          user,
        ),
      ).rejects.toMatchObject({
        errorCode: "SOP_ASSIGNMENT_TERMINAL",
        params: { status },
      });
      expect(h.sops.replyClarification).not.toHaveBeenCalled();
    },
  );

  it("R289：指派为 failed → 刻意放行人工答复（保住 R280 升级后修订重派语义）", async () => {
    const h = harness();
    h.sops.getAssignment.mockResolvedValueOnce({
      assignment: { id: "a-1", targetExecutorId: "exec-1", status: "failed" },
      clarifications: [{ id: "c-1" }],
    } as never);
    await h.controller.humanReply(
      "a-1",
      "c-1",
      { resolution: "answered", answer: "revised" } as never,
      user,
    );
    expect(h.sops.replyClarification).toHaveBeenCalledTimes(1);
  });
});

describe("SopController —— 单条取消指派（R289）", () => {
  it("assignmentActions 未装配（既有 3 参定位构造）→ 显式抛 503 DEPENDENCY_UNAVAILABLE", async () => {
    const h = harness();
    await expect(
      h.controller.cancelAssignment(
        "11111111-1111-4111-8111-111111111111",
        undefined,
        { id: 9, username: "admin" },
        "127.0.0.1",
      ),
    ).rejects.toMatchObject({ errorCode: "DEPENDENCY_UNAVAILABLE" });
  });

  it("透传 assignmentId / 可选 reason（含空 body undefined）与审计上下文", async () => {
    const h = harness();
    const assignmentActions = {
      cancelAssignment: jest.fn(async (input: Any) => ({
        assignment: { id: input.assignmentId, status: "cancelled" },
        previousStatus: "blocked",
      })),
    };
    const controller = new SopController(
      h.sops as never,
      h.media as never,
      h.executors as never,
      null,
      null,
      assignmentActions as never,
    );

    const r1 = await controller.cancelAssignment(
      "11111111-1111-4111-8111-111111111111",
      undefined,
      { id: 12, username: "ops" },
      "10.0.0.5",
    );
    expect(r1.assignment.status).toBe("cancelled");
    expect(assignmentActions.cancelAssignment).toHaveBeenLastCalledWith({
      assignmentId: "11111111-1111-4111-8111-111111111111",
      reason: undefined,
      actor: "user:12",
      audit: { userId: 12, username: "ops", ip: "10.0.0.5" },
    });

    await controller.cancelAssignment(
      "11111111-1111-4111-8111-111111111111",
      { reason: "人工取消" },
      { id: "not-a-number", username: "svc" },
    );
    expect(assignmentActions.cancelAssignment).toHaveBeenLastCalledWith({
      assignmentId: "11111111-1111-4111-8111-111111111111",
      reason: "人工取消",
      actor: "user:not-a-number",
      audit: { userId: null, username: "svc", ip: null },
    });
  });
});

describe("SopController —— 指派目标解析", () => {
  const user = { id: "admin-1" };

  it("给 executorId → 直接使用（不走地址查询）", async () => {
    const h = harness();
    await h.controller.assign("sop-1", { executorId: "exec-x" } as never, user);
    expect(h.calls.assign).toMatchObject({
      sopId: "sop-1",
      executorId: "exec-x",
    });
    expect(h.executors.findByAddress).not.toHaveBeenCalled();
  });

  it("只给 executorAddress → 解析成 id", async () => {
    const h = harness();
    await h.controller.assign(
      "sop-1",
      { executorAddress: "office-pc-07:8002" } as never,
      user,
    );
    expect(h.calls.assign).toMatchObject({ executorId: "exec-by-addr" });
  });

  it("地址查不到 → 404 NotFound（不泄露执行器存在性），且**不落指派**（不得退化成随便派一台）", async () => {
    const h = harness();
    let thrown: unknown;
    try {
      await h.controller.assign(
        "sop-1",
        { executorAddress: "ghost:9999" } as never,
        user,
      );
    } catch (err) {
      thrown = err;
    }
    // 反枚举：403 暗示「资源存在但你无权」，会泄露执行器存在性；
    // 「不存在」必须如实回 404。异常类随 status 映射（STATUS_TO_EXCEPTION）。
    expect(thrown).toBeInstanceOf(NotFoundException);
    expect((thrown as NotFoundException).getStatus()).toBe(404);
    expect((thrown as AppError).errorCode).toBe(
      ErrorCode.SOP_EXECUTOR_NOT_FOUND_BY_ADDRESS,
    );
    expect(h.sops.assign).not.toHaveBeenCalled();
  });

  it("两者都缺 → Forbidden，且不落指派", async () => {
    const h = harness();
    await expect(
      h.controller.assign("sop-1", {} as never, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.sops.assign).not.toHaveBeenCalled();
  });

  it("executorId 优先于 executorAddress（同时给时按 id 走）", async () => {
    const h = harness();
    await h.controller.assign(
      "sop-1",
      {
        executorId: "exec-primary",
        executorAddress: "office-pc-07:8002",
      } as never,
      user,
    );
    expect(h.calls.assign.executorId).toBe("exec-primary");
    expect(h.executors.findByAddress).not.toHaveBeenCalled();
  });
});

describe("SopController —— 编辑走工作副本语义", () => {
  it("PATCH 经 draft() 重写工作副本，title 缺省时沿用原值（不清空）", async () => {
    const h = harness();
    await h.controller.update("sop-1", { bodyMarkdown: "新正文" } as never);
    expect(h.calls.draft).toMatchObject({
      slug: "daily-report",
      title: "日报", // 沿用，不是 undefined
      bodyMarkdown: "新正文",
      // R34-A1（轴 4）：归属字段**不得二次加前缀**。旧实现把实体里已带
      // `user:` 的 createdBy 再套一层（user:user:<uuid>）——当前仅因 draft()
      // 对已存在的 slug 不写 createdBy 才没污染落库值，属层间契约失真：
      // 任何让 draft 沿用入参的改动都会把属主改成这种不可解析的形态。
      createdBy: "user:owner-9",
    });
  });

  it("PATCH 不改写属主：createdBy 传的是库里原值（不重新烙成编辑器）", async () => {
    const h = harness();
    await h.controller.update("sop-1", { bodyMarkdown: "x" } as never);
    // 编辑权 ≠ 归属权：createdBy 必须仍是原属主，而不是当前操作者
    expect(h.calls.draft.createdBy).not.toContain("user:user:");
    expect(h.calls.draft.createdBy).toBe("user:owner-9");
  });

  it("PATCH 显式给 title → 采用新值", async () => {
    const h = harness();
    await h.controller.update("sop-1", { title: "新标题" } as never);
    expect(h.calls.draft.title).toBe("新标题");
  });

  it("PATCH 不直接改实体（先 getSop 取工作副本再 draft）", async () => {
    const h = harness();
    await h.controller.update("sop-1", { title: "t" } as never);
    expect(h.sops.getSop).toHaveBeenCalledWith("sop-1");
    expect(h.sops.draft).toHaveBeenCalled();
  });
});

describe("SopController —— 起草/发布/只读面透传", () => {
  it("draft 落 createdBy=user:<id>，applicationId 缺省补 null", async () => {
    const h = harness();
    await h.controller.draft({ slug: "s", title: "t" } as never, {
      id: "admin-7",
    });
    expect(h.calls.draft).toMatchObject({
      slug: "s",
      title: "t",
      applicationId: null,
      createdBy: "user:admin-7",
    });
  });

  it("publish 落 publishedBy=user:<id>（发布权=指令注入权，必须可追溯）", async () => {
    const h = harness();
    await h.controller.publish(
      "sop-1",
      { bump: "minor", changelog: "c" } as never,
      { id: 7 },
      "10.0.0.9",
    );
    expect(h.calls.publish).toEqual({
      sopId: "sop-1",
      bump: "minor",
      changelog: "c",
      publishedBy: "user:7",
      // R41-A1：审计上下文随调用一起进 service（谁 + 从哪来）；P2（2026-10-25
      // 审计）起 username 一并透传（CurrentUser 不带 username 时落 null）。
      audit: { userId: 7, username: null, ip: "10.0.0.9" },
    });
  });

  it("只读端点直通 service（detail/versions/assignments/assignment/mediaList/assignable）", async () => {
    const h = harness();
    await expect(h.controller.detail("sop-1")).resolves.toMatchObject({
      id: "sop-1",
    });
    await expect(h.controller.versions("sop-1")).resolves.toHaveLength(1);
    await expect(h.controller.assignments("sop-1")).resolves.toHaveLength(1);
    await expect(h.controller.assignment("a-1")).resolves.toMatchObject({
      assignment: { id: "a-1" },
    });
    await expect(h.controller.mediaList("a-1")).resolves.toHaveLength(1);
    await expect(h.controller.assignableExecutors()).resolves.toHaveLength(1);
  });
});

describe("SopController —— 按 slug 取详情（agent / MCP 跨端同口径）", () => {
  it("GET /sop/by-slug/:slug 直通 getBySlug（200 返回 Sop 实体）", async () => {
    const h = harness();
    await expect(
      h.controller.detailBySlug("daily-report"),
    ).resolves.toMatchObject({
      id: "sop-by-daily-report",
      slug: "daily-report",
    });
    expect(h.sops.getBySlug).toHaveBeenCalledWith("daily-report");
    expect(h.sops.getSop).not.toHaveBeenCalled();
  });

  it("slug 不存在 → 透传 SOP_NOT_FOUND（全局 filter 映射 404），不吞成空对象", async () => {
    const h = harness();
    h.sops.getBySlug.mockRejectedValueOnce(
      new AppError(ErrorCode.SOP_NOT_FOUND, { sopId: "missing-slug" }),
    );
    await expect(
      h.controller.detailBySlug("missing-slug"),
    ).rejects.toMatchObject({ errorCode: ErrorCode.SOP_NOT_FOUND });
  });

  it("路由声明顺序：by-slug 必须排在 :id 之前，否则动态段吞掉整条路径", () => {
    const names = Object.getOwnPropertyNames(SopController.prototype);
    expect(names.indexOf("detailBySlug")).toBeGreaterThan(-1);
    expect(names.indexOf("detailBySlug")).toBeLessThan(names.indexOf("detail"));
  });
});

describe("R34-A1 轴2 · 媒体面的鉴权边界（blob 不得匿名可猜）", () => {
  it("媒体下载/清单挂在 ADMIN-only 控制器上：类级 Roles=ADMIN 且未被 @Public 放行", () => {
    // 清单端点（GET /sop/assignments/:id/media）本身不做归属断言——它靠的是
    // **整个控制器的角色门**：无 JWT 不可达、非 ADMIN 不可达。这条钉子钉的是
    // 那个前提本身（有人给某个 handler 加 @Public 或摘掉类级 @Roles 时会红）。
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, SopController)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, SopController)).toEqual([
      UserRole.ADMIN,
    ]);
    // 下载 handler 不得单独悬挂任何「公开」元数据
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, SopController.prototype.downloadMedia),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(ROLES_KEY, SopController.prototype.downloadMedia),
    ).toBeUndefined();
  });

  it("未知 mediaId → 404（不泄露「存在性」，也不回落到任何默认路径）", async () => {
    const h = harness();
    h.media.requireById.mockRejectedValueOnce(
      new NotFoundException("media not found"),
    );
    await expect(
      h.controller.downloadMedia("missing-id", fakeRes() as never),
    ).rejects.toThrow(NotFoundException);
    expect(h.media.openStream).not.toHaveBeenCalled();
  });
});

describe("切片 D2 · 收件箱 SOP 小节 USER 放行（只读双角色，写面保持 ADMIN）", () => {
  // 与 agent 模块 inbox-viewer.spec.ts 同款：真 RolesGuard + 元数据断言。
  const guard = new RolesGuard(new Reflector());
  const guardContext = (handler: object, user: AuthUser) =>
    ({
      getHandler: () => handler,
      getClass: () => SopController,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as never;

  const USER = {
    id: 11,
    username: "u1",
    email: "u1@example.test",
    role: UserRole.USER,
    isActive: true,
  } as AuthUser;
  const ADMIN = {
    id: 1,
    username: "admin",
    email: "admin@example.test",
    role: UserRole.ADMIN,
    isActive: true,
  } as AuthUser;

  it("类级 ADMIN 保留；两个收件箱只读端点的方法级元数据放行给 USER", () => {
    expect(Reflect.getMetadata(ROLES_KEY, SopController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        SopController.prototype.listPendingClarifications,
      ),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        SopController.prototype.listLaggingAssignments,
      ),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
    // 未放行的读端点（如 SOP 清单）不得被波及。
    expect(
      Reflect.getMetadata(ROLES_KEY, SopController.prototype.list),
    ).toBeUndefined();
    // 写面（答复澄清）不得被波及。
    expect(
      Reflect.getMetadata(ROLES_KEY, SopController.prototype.humanReply),
    ).toBeUndefined();
    // 两个放行端点都不是 @Public（JwtAuthGuard 不让路）。
    expect(
      Reflect.getMetadata(
        IS_PUBLIC_KEY,
        SopController.prototype.listPendingClarifications,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        IS_PUBLIC_KEY,
        SopController.prototype.listLaggingAssignments,
      ),
    ).toBeUndefined();
  });

  it("RolesGuard：USER/ADMIN 均可过两个收件箱只读端点（其余 handler USER 仍 403）", () => {
    for (const handler of [
      SopController.prototype.listPendingClarifications,
      SopController.prototype.listLaggingAssignments,
    ]) {
      expect(guard.canActivate(guardContext(handler, USER))).toBe(true);
      expect(guard.canActivate(guardContext(handler, ADMIN))).toBe(true);
    }
    // USER 依旧过不了的对照：SOP 清单（类级 ADMIN）与写面 humanReply。
    expect(
      guard.canActivate(guardContext(SopController.prototype.list, USER)),
    ).toBe(false);
    expect(
      guard.canActivate(guardContext(SopController.prototype.humanReply, USER)),
    ).toBe(false);
  });
});

describe("SopController —— 媒体下载响应头", () => {
  it("Content-Type/Length 来自真实对象，文件名经 encodeURIComponent（防头注入）", async () => {
    const h = harness();
    const res = fakeRes();
    await h.controller.downloadMedia("m-1", res as never);

    expect(res.headers["Content-Type"]).toBe("video/mp4");
    expect(res.headers["Content-Length"]).toBe("12345");
    // 未编码的引号会截断 filename 参数并可能注入额外头
    expect(res.headers["Content-Disposition"]).toBe(
      `attachment; filename="${encodeURIComponent('澄清 录屏 "final".mp4')}"`,
    );
    expect(res.headers["Content-Disposition"]).not.toContain('"final"');
    expect(h.media.openStream).toHaveBeenCalled();
  });

  it("mime 缺失时回落 application/octet-stream（不得发出空 Content-Type）", async () => {
    const h = harness();
    h.media.openStream.mockReturnValueOnce({
      stream: { pipe: jest.fn((r: Any) => r.end()) },
      size: 1,
      mime: null,
      name: "x.bin",
    });
    const res = fakeRes();
    await h.controller.downloadMedia("m-2", res as never);
    expect(res.headers["Content-Type"]).toBe("application/octet-stream");
  });
});

describe("DraftSopDto —— title 空串/纯空白防线（对齐前端 c5c46a58）", () => {
  // 与 main.ts 全局管道同参：whitelist + transform + forbidNonWhitelisted
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  function validate(value: object): Promise<DraftSopDto> {
    return pipe.transform(value, {
      type: "body",
      metatype: DraftSopDto,
    }) as Promise<DraftSopDto>;
  }

  const validDraft = { slug: "daily-report", title: "日报" };

  it("合法 title → 放行", async () => {
    const dto = await validate(validDraft);
    expect(dto.title).toBe("日报");
  });

  it("空串 title → 400（API 直调不得绕过前端拦截）", async () => {
    await expect(validate({ ...validDraft, title: "" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("纯空白 title → 400（IsNotEmpty 只挡空串，\S 补住纯空白）", async () => {
    for (const t of ["   ", "\t\n"]) {
      await expect(validate({ ...validDraft, title: t })).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it("title 缺失 → 400（IsString 失败，不得静默成 undefined）", async () => {
    await expect(validate({ slug: "daily-report" })).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe("UpdateSopDto —— PATCH title 空值防线（对齐 DraftSopDto 67ddaa9e）", () => {
  // 与 main.ts 全局管道同参：whitelist + transform + forbidNonWhitelisted
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  function validate(value: object): Promise<UpdateSopDto> {
    return pipe.transform(value, {
      type: "body",
      metatype: UpdateSopDto,
    }) as Promise<UpdateSopDto>;
  }

  it("title 缺省 → 放行（PATCH 不传 = 沿用原值，可选语义不得误伤）", async () => {
    const dto = await validate({ bodyMarkdown: "# 正文" });
    expect(dto.title).toBeUndefined();
    expect(dto.bodyMarkdown).toBe("# 正文");
  });

  it("显式空串 title → 400（DraftSopDto 已设防，PATCH 直调不得绕过）", async () => {
    await expect(validate({ title: "" })).rejects.toThrow(BadRequestException);
  });

  it("显式纯空白 title → 400（IsNotEmpty 只挡空串，\\S 补住纯空白）", async () => {
    for (const t of ["   ", "\t\n"]) {
      await expect(validate({ title: t })).rejects.toThrow(BadRequestException);
    }
  });
});
