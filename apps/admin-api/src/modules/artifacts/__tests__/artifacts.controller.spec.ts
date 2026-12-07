import { Response } from "express";
import { Reflector } from "@nestjs/core";
import {
  ArgumentsHost,
  BadRequestException,
  ExecutionContext,
} from "@nestjs/common";
import { EXCEPTION_FILTERS_METADATA } from "@nestjs/common/constants";
import { MulterError } from "multer";
import { ArtifactsController } from "../artifacts.controller";
import { ArtifactUploadExceptionFilter } from "../artifact-upload-error.filter";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import { AuditService } from "../../audit/audit.service";

const fakeSha =
  "9d06d8cd98ef94ef4f49c7d3d5e6a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e";

const makeSvc = () =>
  ({
    assertArtifactReadable: jest.fn().mockResolvedValue(undefined),
    openArtifact: jest.fn().mockResolvedValue({
      stream: { on: jest.fn() },
      fileSize: 11,
      contentType: "text/csv",
      sha256: fakeSha,
    }),
  }) as unknown as ConstructorParameters<typeof ArtifactsController>[0] & {
    assertArtifactReadable: jest.Mock;
    openArtifact: jest.Mock;
  };

const makeRes = () => ({ setHeader: jest.fn() }) as unknown as Response;

/**
 * E-P2-P6：下载路由必须在响应头下发实际字节 sha256（X-SHA256）。
 * 这里只钉「controller 把 svc 返回的 sha256 写进 X-SHA256 响应头」这一契约，
 * 字节回环由 artifacts.service.spec 覆盖。
 */
describe("ArtifactsController.download（E-P2-P6 X-SHA256 头）", () => {
  it("把 openArtifact 返回的 sha256 写入 X-SHA256 响应头", async () => {
    const svc = makeSvc();
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const controller = new ArtifactsController(
      svc as never,
      audit as unknown as AuditService,
    );

    const res = makeRes();

    await expect(
      controller.download("exec-1", "report.csv", res, {
        username: "root",
      } as never),
    ).resolves.toBeUndefined();

    expect(svc.openArtifact).toHaveBeenCalledWith("exec-1", "report.csv");
    expect(res.setHeader).toHaveBeenCalledWith("X-SHA256", fakeSha);
  });
});

/**
 * GCO §5：产物清单/下载/索引三个读端点从 ADMIN-only 改为任意登录用户可达；
 * 归属收窄由 ArtifactsService 按 viewer 执行（U1 只见自己/editor+项目、无主
 * 不可见、ADMIN 全量——见 artifacts-ownership.spec.ts 的副作用断言）。
 * 上传机器通道仍不带 @Roles，token 凭据权威不变。
 * download 成功路径仍落 artifact.download 审计（best-effort）。
 */
describe("ArtifactsController（GCO §5 归属读面 + 下载审计）", () => {
  const guard = new RolesGuard(new Reflector());
  const ctxWith = (
    handler: (...args: any[]) => unknown,
    role: UserRole,
  ): ExecutionContext =>
    ({
      getHandler: () => handler,
      getClass: () => ArtifactsController,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    }) as unknown as ExecutionContext;

  it("三读端点不声明 @Roles —— 任意登录用户可达", () => {
    for (const name of ["listArtifactRows", "list", "download"] as const) {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          ArtifactsController.prototype[
            name as keyof typeof ArtifactsController.prototype
          ] as unknown as object,
        ),
      ).toBeUndefined();
    }
  });

  it("RolesGuard 对三读端点放行普通用户与 ADMIN；归属由 service 收窄", () => {
    for (const name of ["listArtifactRows", "list", "download"] as const) {
      const handler = ArtifactsController.prototype[
        name as keyof typeof ArtifactsController.prototype
      ] as unknown as (...args: any[]) => unknown;
      expect(guard.canActivate(ctxWith(handler, UserRole.USER))).toBe(true);
      expect(guard.canActivate(ctxWith(handler, UserRole.ADMIN))).toBe(true);
    }
  });

  it("upload (executor machine channel) carries no @Roles — token credential stays authoritative", () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        ArtifactsController.prototype[
          "upload" as keyof typeof ArtifactsController.prototype
        ] as unknown as object,
      ),
    ).toBeUndefined();
  });

  it("download 成功路径落 artifact.download 审计（含 execId/name 与操作人）", async () => {
    const svc = makeSvc();
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const controller = new ArtifactsController(
      svc as never,
      audit as unknown as AuditService,
    );

    await controller.download("exec-1", "report.csv", makeRes(), {
      username: "root",
    } as never);

    expect(svc.assertArtifactReadable).toHaveBeenCalledWith(
      "exec-1",
      expect.objectContaining({ username: "root" }),
    );
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "artifact.download",
        resource: "artifact",
        resourceId: "exec-1/report.csv",
        username: "root",
      }),
    );
  });

  it("audit 写失败不阻断下载（best-effort，仅 warn）", async () => {
    const svc = makeSvc();
    const audit = {
      log: jest.fn().mockRejectedValue(new Error("audit db down")),
    };
    const controller = new ArtifactsController(
      svc as never,
      audit as unknown as AuditService,
    );

    await expect(
      controller.download("exec-1", "report.csv", makeRes(), {
        username: "root",
      } as never),
    ).resolves.toBeUndefined();
    // 流照常进入下发阶段
    expect(svc.openArtifact).toHaveBeenCalledTimes(1);
  });

  it("AuditService 缺席（@Optional 存量装配）时下载不受影响", async () => {
    const svc = makeSvc();
    const controller = new ArtifactsController(svc as never, undefined);
    await expect(
      controller.download("exec-1", "report.csv", makeRes(), undefined),
    ).resolves.toBeUndefined();
    expect(svc.openArtifact).toHaveBeenCalledTimes(1);
  });
});

/**
 * ARTIFACT-THROTTLE（2026-12-02，executor-runtime 审计发现 3 的限流面）：
 * `PUT /api/executions/:execId/artifacts/:name` 此前没有独立档位 ⇒ 落全局
 * 60/min 且桶键是出口 IP。同 NAT 后 3 台执行器同时收尾（3×20 个产物）即打满，
 * 429 又落在执行器「确定性 4xx ⇒ 跳过」分支 ⇒ **产物静默丢弃**。
 *
 * 本组用例钉住三件事：
 *   (a) 上传路由**有**机器面独立档且默认 600（> 全局 60，否则等于没加）；
 *   (b) 读/预览路由**没有**该档 —— 只加在 PUT，人操作面继续走全局兜底；
 *   (c) env 覆盖生效（重新求值模块体，与 PULL-THROTTLE 同款隔离手法）。
 *
 * 反证：删掉 `@Throttle(ARTIFACT_UPLOAD_THROTTLE)` ⇒ (a) 的 limit 变 undefined
 * ⇒ 立刻红（这正是修复前「落全局 60」的形态）。
 */
describe("ArtifactsController.upload —— ARTIFACT-THROTTLE 机器面独立档", () => {
  const LIMIT_KEY = "THROTTLER:LIMITdefault";
  const TTL_KEY = "THROTTLER:TTLdefault";
  const SKIP_KEY = "THROTTLER:SKIPdefault";

  const handlerOf = (proto: object, prop: string): object =>
    Object.getOwnPropertyDescriptor(proto, prop)?.value as object;

  const readThrottle = (handler: object) => ({
    limit: Reflect.getMetadata(LIMIT_KEY, handler),
    ttl: Reflect.getMetadata(TTL_KEY, handler),
    skip: Reflect.getMetadata(SKIP_KEY, handler),
  });

  const uploadThrottle = () =>
    readThrottle(handlerOf(ArtifactsController.prototype, "upload"));

  /** 重求值 controller 模块体（positiveInt 重新读 env），并手工恢复 env。 */
  const uploadThrottleWithEnv = (
    limit?: string,
    ttl?: string,
  ): ReturnType<typeof uploadThrottle> => {
    const prevLimit = process.env.ARTIFACT_UPLOAD_THROTTLE_LIMIT;
    const prevTtl = process.env.ARTIFACT_UPLOAD_THROTTLE_TTL;
    if (limit === undefined) delete process.env.ARTIFACT_UPLOAD_THROTTLE_LIMIT;
    else process.env.ARTIFACT_UPLOAD_THROTTLE_LIMIT = limit;
    if (ttl === undefined) delete process.env.ARTIFACT_UPLOAD_THROTTLE_TTL;
    else process.env.ARTIFACT_UPLOAD_THROTTLE_TTL = ttl;

    try {
      let value: ReturnType<typeof uploadThrottle> | undefined;
      jest.resetModules();
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require("../artifacts.controller");
        value = readThrottle(
          Object.getOwnPropertyDescriptor(
            mod.ArtifactsController.prototype,
            "upload",
          )?.value as object,
        );
      });
      return value as ReturnType<typeof uploadThrottle>;
    } finally {
      if (prevLimit === undefined)
        delete process.env.ARTIFACT_UPLOAD_THROTTLE_LIMIT;
      else process.env.ARTIFACT_UPLOAD_THROTTLE_LIMIT = prevLimit;
      if (prevTtl === undefined)
        delete process.env.ARTIFACT_UPLOAD_THROTTLE_TTL;
      else process.env.ARTIFACT_UPLOAD_THROTTLE_TTL = prevTtl;
      jest.resetModules();
    }
  };

  it("(a) PUT upload 带独立档位元数据，默认 limit=600 / ttl=60000", () => {
    const { limit, ttl } = uploadThrottle();
    // undefined = 没有 @Throttle ⇒ 回落到全局 60（修复前的形态）。
    expect(limit).toBe(600);
    expect(ttl).toBe(60_000);
  });

  it("(a') 独立档必须高于全局默认 60——否则等同于没加", () => {
    expect(uploadThrottle().limit).toBeGreaterThan(60);
  });

  it("(a'') 不 skip throttler（有限档，不是无限放行）", () => {
    expect(uploadThrottle().skip).toBeUndefined();
  });

  it("(b) 读/预览路由没有机器面档 —— 只加在 PUT，人操作面走全局兜底", () => {
    for (const name of ["list", "listArtifactRows", "download"] as const) {
      expect({
        name,
        throttle: readThrottle(handlerOf(ArtifactsController.prototype, name)),
      }).toEqual({
        name,
        throttle: { limit: undefined, ttl: undefined, skip: undefined },
      });
    }
  });

  it("(c) ARTIFACT_UPLOAD_THROTTLE_LIMIT/TTL 可覆盖；非法值回退默认", () => {
    expect(uploadThrottleWithEnv("1200", "30000")).toEqual({
      limit: 1200,
      ttl: 30_000,
      skip: undefined,
    });
    expect(uploadThrottleWithEnv("not-a-number", "")).toEqual({
      limit: 600,
      ttl: 60_000,
      skip: undefined,
    });
  });
});

/**
 * P2-2：multer 的 LIMIT_FILE_SIZE 在 handler 之前抛出，必须归一为
 * service 二次校验同款 400 + ARTIFACT_TOO_LARGE（而不是框架默认 413/裸码）。
 */
describe("ArtifactUploadExceptionFilter（P2-2）", () => {
  const hostWith = () => {
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: "/api/executions/exec/artifacts/a.bin",
          method: "PUT",
        }),
        getResponse: () => res,
      }),
    } as unknown as ArgumentsHost;
    return { host, res };
  };

  it("LIMIT_FILE_SIZE → 400 + errorCode=ARTIFACT_TOO_LARGE", () => {
    const { host, res } = hostWith();
    new ArtifactUploadExceptionFilter().catch(
      new MulterError("LIMIT_FILE_SIZE", "file"),
      host,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 400,
        errorCode: "ARTIFACT_TOO_LARGE",
        params: null,
      }),
    );
  });

  it("其它异常走全局 filter 口径，不被误映射为超限", () => {
    const { host, res } = hostWith();
    new ArtifactUploadExceptionFilter().catch(
      new BadRequestException("not a multer limit"),
      host,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].errorCode).not.toBe("ARTIFACT_TOO_LARGE");
  });

  it("upload 路由挂了该过滤器（装饰器接线回归）", () => {
    const handler = ArtifactsController.prototype.upload as object;
    expect(
      Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, handler) as unknown[],
    ).toContain(ArtifactUploadExceptionFilter);
  });
});
