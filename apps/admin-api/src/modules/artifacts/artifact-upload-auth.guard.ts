import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Request } from "express";
import { TaskExecution } from "../task/entities/task-execution.entity";
import { ArtifactsService } from "./artifacts.service";

/**
 * 产物上传的**前置**执行器凭据校验。
 *
 * 为什么必须有这一层：PUT /executions/:execId/artifacts/:name 是 `@Public()`
 * 路由，真正的凭据校验原先只在 handler 内（`verifyUploadAuth`）。而
 * `FileInterceptor` 是嵌套在路由上的 interceptor，请求生命周期中 **guards
 * 先于 interceptors** 执行；没有本 guard 时，未认证请求会先被 multer
 * memoryStorage 完整读入最多 100MB 到 Node 堆，之后才在 handler 里收到 401。
 * 单个匿名请求即可制造大块堆分配，并发若干请求即可把 admin-api 打爆。
 *
 * 本 guard 在 body 解析之前完成同一套 `verifyUploadAuth`（共享令牌默认拒绝、
 * per-executor / 广播目标令牌判定），成功时把执行行挂到请求上，handler 复用
 * 结果，避免二次 bcrypt；直接单元测试裸调 controller.upload（不经过 Nest
 * guard）时仍保留 handler 内的兜底校验。
 */
export type ArtifactUploadRequest = Request & {
  artifactExecution?: TaskExecution;
};

@Injectable()
export class ArtifactUploadAuthGuard implements CanActivate {
  constructor(private readonly svc: ArtifactsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ArtifactUploadRequest>();
    const execId = req.params?.execId;
    const auth = req.headers?.authorization;
    req.artifactExecution = await this.svc.verifyUploadAuth(
      typeof execId === "string" ? execId : "",
      typeof auth === "string" ? auth : undefined,
    );
    return true;
  }
}
