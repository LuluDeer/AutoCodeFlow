import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Optional,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { extractBearerCredential } from "../../common/guards/jwt-auth.guard";
import { looksLikeApiKey } from "../api-keys/api-key.util";
import { parseApiKeyScopes } from "../api-keys/entities/api-key.entity";
import { ApiKeysService } from "../api-keys/api-keys.service";
import {
  A2A_PRINCIPAL_REQUEST_KEY,
  assertA2aProtocolVersion,
  hasA2aWord,
  readVersionHeader,
  type A2aPrincipal,
} from "./a2a-auth.util";

/** 路由声明所需能力词的元数据键（handler 级，`@A2aRequires`）。 */
export const A2A_WORD_KEY = "a2aWord";

/**
 * 声明本路由需要的能力词（`a2a:task:create|read|cancel`）。
 *
 * 为什么是「声明所需词」而不是「按 method 猜」：A2A 面里读/写与词的对应关系
 * 是协议承诺（卡片里逐条列出），任何按 HTTP 方法推断的默认值迟早与卡片漂移。
 */
export const A2aRequires = (word: string): MethodDecorator =>
  SetMetadata(A2A_WORD_KEY, word);

/**
 * A2A 入站鉴权守卫（R38 · P0-1）。
 *
 * ## 为什么是守卫而不是 controller 里的 if
 *
 * 与 P4-E `GateMachineReportGuard` 同款理由：本面是 `@Public()`（给全局
 * `JwtAuthGuard` 让路）+ `@WriteGuard(scope:'token')`（route-authz-matrix 的
 * `declared-token` 形态），真正的鉴权由本守卫承担。判定有四段，任何一段散进
 * controller 都会在「下一个人照着抄一条 A2A 路由」时被漏掉：
 *
 *   1. **形态**：bearer 只接受 `acf_`（JWT 是人面，两条面不互相借道）；
 *   2. **有效性**：交给既有 `ApiKeysService.authenticate`（sha256 查表 + 吊销 +
 *      过期 + 属主失活闸 + lastUsedAt 节流刷新 + 失败审计）；
 *   3. **能力词**：本路由声明的 `@A2aRequires(word)` 必须在 `api_keys.scopes`
 *      词表里（缺失 → 403 `API_KEY_SCOPE_DENIED`，**可区分于** 401 的
 *      `API_KEY_INVALID`：凭据本身有效，只是无权做这件事）；
 *   4. **版本**：`A2A-Version` 头不认识 → 400（在业务逻辑之前拒绝）。
 *
 * ## 为什么不吃 `ApiKeyAuth` facade（与 gate 面不同）
 *
 * facade 是「全局 JwtAuthGuard 的 acf_ 分支」，它按 **method × path** 套旧的
 * 三档矩阵：POST 一律要 `manage`。P0-1 明确**不允许**外部凭 `manage` 粗桶跑
 * A2A（§5.2），所以本守卫只取 facade 的**凭据部分**（同一 `ApiKeysService`、
 * 同一 sha256 表、同一吊销语义），scope 判定换成能力词。这也是我们**不新增
 * 令牌类型**的原因：凭据仍是 `acf_` key，只是词表多三个域。
 */
@Injectable()
export class A2aAuthGuard implements CanActivate {
  constructor(
    // 凭据闸：装配缺席（旧测试模块只装了 common/guards）时按 fail-closed 401。
    @Optional() private readonly apiKeys?: ApiKeysService,
    // Reflector 必须存在：它是「这条路由要什么词」的唯一读取途径，
    // 缺席就等于拿不到判定依据 ⇒ 下方 fail-closed。
    @Optional() private readonly reflector?: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Record<string, unknown>>();

    // 1. 形态：机器面只认 acf_。
    const credential = extractBearerCredential(req);
    if (!looksLikeApiKey(credential)) {
      throw new AppError(ErrorCode.API_KEY_INVALID);
    }
    // 2. 有效性（含属主失活闸）。
    if (!this.apiKeys) {
      // 装配缺席 ⇒ fail-closed，绝不放过未认证请求。
      throw new AppError(ErrorCode.API_KEY_INVALID);
    }
    const { apiKey } = await this.apiKeys.authenticate(credential as string);
    if (!apiKey) {
      throw new AppError(ErrorCode.API_KEY_INVALID);
    }

    // 3. 能力词。
    const words = parseApiKeyScopes(apiKey.scopes);
    const required = this.reflector?.getAllAndOverride<string | undefined>(
      A2A_WORD_KEY,
      [context.getHandler(), context.getClass()],
    );
    // 没声明所需词 ⇒ **fail-closed**。这不是洁癖：若将来有人新增一条 A2A 路由却忘了
    // 挂 `@A2aRequires`，默认放行等于任何有效 acf_ key 都能调它——一个漏注解就变成
    // 一个越权面。宁可 403 逼补注解。
    if (!required) {
      throw new AppError(ErrorCode.API_KEY_SCOPE_DENIED, {
        reason:
          "该 A2A 路由未声明所需能力词（@A2aRequires），按 fail-closed 拒绝",
      });
    }
    if (!hasA2aWord(words, required)) {
      throw new AppError(ErrorCode.API_KEY_SCOPE_DENIED, {
        reason:
          `A2A 调用需要该 API Key 持有 ${required} 扩展域` +
          "（api_keys.scopes 词表，与 task:trigger / task:logs 同款；" +
          "manage 档也不会自动获得该权限）",
      });
    }

    // 4. 版本协商。
    assertA2aProtocolVersion(readVersionHeader(req));

    const principal: A2aPrincipal = {
      apiKeyId: apiKey.id,
      userId: apiKey.userId,
      keyPrefix: apiKey.keyPrefix,
      scope: apiKey.scope,
      words,
      principalKind: apiKey.principalKind,
      agentRef: apiKey.agentRef ?? null,
    };
    req[A2A_PRINCIPAL_REQUEST_KEY] = principal;
    return true;
  }
}
