import { Body, Headers, HttpCode, HttpStatus, Post } from "@nestjs/common";
import {
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
} from "@nestjs/swagger";
import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { AppError } from "../../common/errors/app-error";
import { ExecutorBindingApiBase } from "./executor-binding.guard";
import type { ExecutorPullService } from "./executor-pull.service";
import type { ExecutorService } from "./executor.service";
import {
  ExecutorPullAckDto,
  ExecutorPullAckResponseDto,
} from "./dto/executor-pull-ack.dto";

/**
 * W38-3（r73 P0-1 中台半边）：执行器「已领取」回执端点。
 *
 * ## 为什么是独立 base 类而不是往 ExecutorController 里塞 handler
 * `executor.controller.ts` 已在体量基线上顶格（nonCommentLines 1265/1270、
 * 最长函数 153），再加一个带 8 个 Swagger 装饰器的 handler 必然越线；而基线
 * 「只减不增」、本切片不重签。照 `ExecutorBindingApiBase` 的现成先例
 * （Round3 D2：controller 顶格后把路由放 base 类、经继承挂上），Nest 的
 * MetadataScanner 会遍历原型链（已在 node_modules 里核实），路由照常注册。
 *
 * ## 鉴权
 * 与 pull 完全同款：`@Public()` + `@WriteGuard("executor", scope:"token")` +
 * `authenticateMachineRequest(address, token, {deviceFingerprint, executorId})`，
 * 且必须 `via === "per-executor"`（共享令牌不证明「你就是这台」，pull 已按
 * SEC-R3-2 拒绝；ack 同样不能让别人替自己压掉 stale 恢复）。返回的 executor
 * 行身份交给 service 做归属校验。
 */
export abstract class ExecutorPullAckApiBase extends ExecutorBindingApiBase {
  /** 由 ExecutorController 的构造器参数属性实现（protected readonly）。 */
  protected abstract readonly svc: ExecutorService;
  protected abstract readonly pullService: ExecutorPullService | null;

  @Public()
  @WriteGuard("executor", {
    scope: "token",
    reason: "执行器上报 pull 领取回执（W38-3；机器面，非用户会话）",
  })
  @Post("pull/ack")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    description:
      "W38-3：pull 执行器在 acceptExecution 成功后上报「已领取」（{executionId, attemptSeq, claimedAt} + 与 pull/heartbeat 同样的 address 身份字段）。幂等：同一 (executionId, attemptSeq) 重复上报返回 200 + changed=false；只接受 RUNNING 且 attemptSeq 相符的行，否则 409；execution 不存在 404。",
    summary: "上报 pull 领取回执（已领取）",
  })
  @ApiBody({ type: ExecutorPullAckDto })
  @ApiOkResponse({ type: ExecutorPullAckResponseDto })
  @ApiResponse({ status: 401, description: "执行器令牌无效" })
  @ApiResponse({ status: 404, description: "执行记录不存在" })
  @ApiResponse({
    status: 409,
    description: "执行不在 RUNNING / attemptSeq 不符 / 执行行不属于当前执行器",
  })
  async ackPullClaim(
    @Body()
    body: {
      address: string;
      executionId: string;
      attemptSeq: number;
      claimedAt: number;
      deviceFingerprint?: string | null;
      executorId?: string | null;
    },
    @Headers("authorization") auth: string,
  ) {
    if (!this.pullService) throw new AppError("EXECUTOR_PULL_UNAVAILABLE");
    const token = auth?.startsWith("Bearer ") ? auth.slice(7) : auth;
    const authz = await this.svc.authenticateMachineRequest(
      body.address,
      token,
      {
        deviceFingerprint: body.deviceFingerprint,
        reportedExecutorId: body.executorId,
      },
    );
    if (!authz.ok || authz.via !== "per-executor") {
      throw new AppError("INVALID_EXECUTOR_TOKEN");
    }
    const executor = authz.executor;
    if (!executor) throw new AppError("EXECUTOR_NOT_FOUND");
    const result = await this.pullService.ackPullClaim(
      {
        executionId: body.executionId,
        attemptSeq: body.attemptSeq,
        claimedAt: body.claimedAt,
      },
      { id: executor.id, address: executor.address },
    );
    return { success: true, ...result };
  }
}
