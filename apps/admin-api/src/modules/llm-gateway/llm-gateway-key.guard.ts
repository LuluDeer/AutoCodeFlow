import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
} from "@nestjs/common";
import { API_KEY_PREFIX } from "../../common/guards/jwt-auth.guard";
import { ApiKeysService } from "../api-keys/api-keys.service";
import { extractGatewayCredential } from "./anthropic/anthropic-translator.util";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import { LlmGatewayError } from "./llm-gateway.errors";

/** 挂到请求上的网关主体（供控制器落台账 / 归因，不回传密钥）。 */
export interface LlmGatewayPrincipal {
  apiKeyId: number;
  userId: number;
  keyPrefix: string;
  scope: string;
}

/**
 * W4-1：OpenAI 兼容面的 API Key 鉴权闸。
 *
 * 复用仓内 `ApiKeysService.authenticate`（sha256 查行 + 过期 / 吊销 / 属主失活
 * 闸），不另造凭据校验；凭据形态必须是 `acf_` 前缀。策略停用位在此一并判定，
 * 模型白名单与速率闸在控制器 / 策略服务内按解析结果落。
 *
 * 全局 JwtAuthGuard 已由控制器上的 `@Public()` 跳过；本闸接受
 * `Authorization: Bearer acf_...` 与 Anthropic SDK `x-api-key: acf_...`。
 */
@Injectable()
export class LlmGatewayKeyGuard implements CanActivate {
  constructor(
    // 凭据闸：装配缺席（单测 / 裁剪部署）时 fail-closed，绝不放过未认证请求。
    @Optional() private readonly apiKeys?: ApiKeysService,
    @Optional() private readonly policy?: LlmGatewayPolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Record<string, unknown>>();
    const credential = extractGatewayCredential(req);
    if (!credential || !credential.startsWith(API_KEY_PREFIX)) {
      throw new LlmGatewayError("LLM_GATEWAY_KEY_INVALID");
    }
    if (!this.apiKeys) {
      throw new LlmGatewayError("LLM_GATEWAY_KEY_INVALID");
    }
    const { apiKey, failure } = await this.apiKeys.authenticate(credential);
    if (!apiKey) {
      // 过期 / 吊销 / 属主失活 / 未知凭据统一 401；failure 仅作归因参数透出。
      throw new LlmGatewayError("LLM_GATEWAY_KEY_INVALID", {
        reason: failure ?? "unknown",
      });
    }

    const policy = this.policy ? await this.policy.getPolicy(apiKey.id) : null;
    if (policy && !policy.enabled) {
      throw new LlmGatewayError("LLM_GATEWAY_POLICY_DISABLED");
    }

    const principal: LlmGatewayPrincipal = {
      apiKeyId: apiKey.id,
      userId: apiKey.userId,
      keyPrefix: apiKey.keyPrefix,
      scope: apiKey.scope,
    };
    const requestRecord = req as Record<string, unknown>;
    requestRecord.gatewayPrincipal = principal;
    // PERF-04：复用 Guard 阶段已读得的策略（含 null=无行默认放行），避免控制器重复查库。
    if (this.policy) {
      requestRecord.gatewayPolicy = policy;
    }
    return true;
  }
}
