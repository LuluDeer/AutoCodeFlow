import { GUARDS_METADATA } from "@nestjs/common/constants";
import { ArtifactsController } from "../artifacts.controller";
import {
  ArtifactUploadAuthGuard,
  type ArtifactUploadRequest,
} from "../artifact-upload-auth.guard";

/**
 * P1 反证：上传路由的凭据校验必须在 `FileInterceptor`（interceptor）之前
 * 执行。本 spec 直接钉住两件事：
 *  1. controller.upload 方法挂了 `ArtifactUploadAuthGuard`（Nest 生命周期
 *     顺序：guards → interceptors，故 guard 先于 multer 读 body）；
 *  2. guard 对合法请求调用 `verifyUploadAuth` 并把执行行挂到 req 上，handler
 *     据此跳过二次 bcrypt；校验失败时异常原样抛出、不落 marker。
 */
describe("ArtifactUploadAuthGuard（上传前置凭据校验）", () => {
  const makeCtx = (req: object) =>
    ({
      switchToHttp: () => ({ getRequest: () => req }),
    }) as never;

  it("upload 路由挂载 ArtifactUploadAuthGuard（guard 先于 FileInterceptor）", () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      ArtifactsController.prototype.upload,
    ) as unknown[] | undefined;
    expect(guards).toContain(ArtifactUploadAuthGuard);
  });

  it("合法 token → verifyUploadAuth 先执行并挂 artifactExecution", async () => {
    const exec = { id: "exec-1" };
    const svc = { verifyUploadAuth: jest.fn().mockResolvedValue(exec) };
    const guard = new ArtifactUploadAuthGuard(svc as never);
    const req = {
      params: { execId: "exec-1" },
      headers: { authorization: "Bearer per-executor" },
    } as unknown as ArtifactUploadRequest;

    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
    expect(svc.verifyUploadAuth).toHaveBeenCalledWith(
      "exec-1",
      "Bearer per-executor",
    );
    expect(req.artifactExecution).toBe(exec);
  });

  it("无效 token → 异常向上抛，不落 marker（handler 不会进入）", async () => {
    const svc = {
      verifyUploadAuth: jest.fn().mockRejectedValue(new Error("invalid")),
    };
    const guard = new ArtifactUploadAuthGuard(svc as never);
    const req = {
      params: { execId: "exec-1" },
      headers: { authorization: "Bearer bad" },
    } as unknown as ArtifactUploadRequest;

    await expect(guard.canActivate(makeCtx(req))).rejects.toThrow("invalid");
    expect(req.artifactExecution).toBeUndefined();
  });
});
