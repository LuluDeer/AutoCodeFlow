import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
} from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import {
  API_KEY_AUTH_FACADE,
  extractBearerCredential,
  type ApiKeyAuthFacade,
} from "../../../common/guards/jwt-auth.guard";
import { looksLikeApiKey } from "../../../modules/api-keys/api-key.util";
import {
  GATE_MACHINE_REQUIRED_SCOPE,
  gateMachineReporterOf,
  type GateMachineReporter,
} from "./gate-machine-report.util";

/** 挂到请求上的机器上报主体（controller 只读它，不再自己判凭据）。 */
export interface GateMachineRequest {
  gateMachine?: GateMachineReporter;
}

/**
 * P4-E · 机器上报入口的鉴权守卫（`wait_event` 事件的 CI / 外部系统面）。
 *
 * ## 为什么是守卫而不是 controller 里的 if
 *
 * 本端点声明为 `@Public()` + `@WriteGuard(scope:'token')`（route-authz-matrix
 * 的 `declared-token` 形态：全局 JwtAuthGuard 让路，鉴权由专用守卫承担）。判定
 * 有三段——凭据形态、凭据有效性/scope、主体归一——任何一段散进 controller 都会
 * 在「下一个人照着抄一条机器面路由」时被漏掉。
 *
 * ## 复用既有鉴权（不新造第二套令牌体系）
 *
 * 1. 只接受 bearer 里的 `acf_…`（API Key）。**不**接受 JWT：人走人工面
 *    （`orchestration-node-gates/:nodeRunId/event`，ADMIN），两条面不互相借道，
 *    否则「机器凭据不得审批人工闸门」的边界会被一次顺手放开；
 * 2. 交给既有 `ApiKeyAuth`（`API_KEY_AUTH_FACADE`）做 sha256 查表 + 吊销/过期 +
 *    **scope 矩阵**（本端点是写面 ⇒ 只有 manage 能过，readonly/trigger 403）；
 * 3. 再显式要求 `manage`：即使将来 `scopes` 词表新增了别的写面词，也不能把
 *    本端点带过去（判定不靠「矩阵碰巧放行」）；
 * 4. 归一成 {@link GateMachineReporter} 挂到 request。**租户判定不在这里**：
 *    它需要节点行（`node_run.owner_user_id`），由 `WaitEventTransportAdapter`
 *    在同一个读事务视图里判（跨模块桥接层不查库）。
 *
 * facade 用 `@Optional()`：仅有的缺席场景是「只装配了 common/guards 的旧测试
 * 模块」，此时 fail-closed 401，绝不放过未认证请求。
 */
@Injectable()
export class GateMachineReportGuard implements CanActivate {
  constructor(
    @Optional()
    @Inject(API_KEY_AUTH_FACADE)
    private readonly apiKeyAuth?: ApiKeyAuthFacade,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<Record<string, unknown> & GateMachineRequest>();
    const credential = extractBearerCredential(req);

    // 1. 形态：机器面只认 `acf_` API Key（JWT 走人工面）。
    if (!looksLikeApiKey(credential)) {
      throw new AppError("API_KEY_INVALID");
    }
    // 2. 有效性 + scope（既有 ApiKeyAuth；401/403 由它按 catalog 抛）。
    if (!this.apiKeyAuth) {
      // 装配缺席 ⇒ fail-closed，不猜。
      throw new AppError("API_KEY_INVALID");
    }
    await this.apiKeyAuth.authenticate(context, credential as string);

    // 3. 主体归一 + 显式 manage（写面）。
    const reporter = gateMachineReporterOf(
      (req as { user?: RequestUser }).user,
    );
    if (!reporter) {
      throw new AppError("API_KEY_INVALID");
    }
    if (reporter.scope !== GATE_MACHINE_REQUIRED_SCOPE) {
      throw new AppError("API_KEY_SCOPE_DENIED", {
        reason:
          "机器上报 wait_event 事件属于写面，需要 manage 档 API Key（readonly / trigger 只能读或被触发）",
      });
    }
    req.gateMachine = reporter;
    return true;
  }
}
