import type { ExecutionContext } from "@nestjs/common";
import { LlmGatewayKeyGuard } from "../llm-gateway-key.guard";

function ctxWith(authorization: string | undefined): ExecutionContext {
  const req: Record<string, unknown> = {
    headers: authorization ? { authorization } : {},
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as ExecutionContext;
}

const KEY = {
  id: 7,
  userId: 3,
  keyPrefix: "acf_abcd",
  scope: "open",
};

function makeApiKeys(auth: { apiKey: typeof KEY } | null) {
  return {
    authenticate: jest.fn(async () => auth ?? { apiKey: null }),
  };
}

function makePolicy(enabled: boolean | null) {
  return {
    getPolicy: jest.fn(async () => (enabled === null ? null : { enabled })),
  };
}

describe("LlmGatewayKeyGuard", () => {
  it("缺少 Authorization 头 → 401 invalid_api_key", async () => {
    const guard = new LlmGatewayKeyGuard(
      makeApiKeys({ apiKey: KEY }) as never,
      makePolicy(null) as never,
    );
    await expect(guard.canActivate(ctxWith(undefined))).rejects.toMatchObject({
      errorCode: "LLM_GATEWAY_KEY_INVALID",
    });
  });

  it("凭据非 acf_ 前缀 → 401 invalid_api_key", async () => {
    const guard = new LlmGatewayKeyGuard(
      makeApiKeys({ apiKey: KEY }) as never,
      makePolicy(null) as never,
    );
    await expect(
      guard.canActivate(ctxWith("Bearer jwt-token")),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_KEY_INVALID" });
  });

  it("凭据校验返回 null（过期 / 吊销 / 属主失活）→ 401", async () => {
    const guard = new LlmGatewayKeyGuard(
      makeApiKeys(null) as never,
      makePolicy(null) as never,
    );
    await expect(
      guard.canActivate(ctxWith("Bearer acf_abc123")),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_KEY_INVALID" });
  });

  it("凭据有效：主体挂到请求上", async () => {
    const guard = new LlmGatewayKeyGuard(
      makeApiKeys({ apiKey: KEY }) as never,
      makePolicy(null) as never,
    );
    const ctx = ctxWith("Bearer acf_abc123");
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    const req = ctx.switchToHttp().getRequest<Record<string, unknown>>();
    expect(req.gatewayPrincipal).toMatchObject({
      apiKeyId: 7,
      userId: 3,
      keyPrefix: "acf_abcd",
      scope: "open",
    });
  });

  it("策略被停用 → 403 policy_disabled", async () => {
    const guard = new LlmGatewayKeyGuard(
      makeApiKeys({ apiKey: KEY }) as never,
      makePolicy(false) as never,
    );
    await expect(
      guard.canActivate(ctxWith("Bearer acf_abc123")),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_POLICY_DISABLED" });
  });

  it("PERF-04：将已查得的 policy（含 null）挂到 req.gatewayPolicy 供控制器复用", async () => {
    const policyRow = { enabled: true, allowedModels: ["gpt-4o-mini"] };
    const guardWithRow = new LlmGatewayKeyGuard(
      makeApiKeys({ apiKey: KEY }) as never,
      { getPolicy: jest.fn(async () => policyRow) } as never,
    );
    const ctx1 = ctxWith("Bearer acf_abc123");
    await expect(guardWithRow.canActivate(ctx1)).resolves.toBe(true);
    expect(
      ctx1.switchToHttp().getRequest<Record<string, unknown>>().gatewayPolicy,
    ).toBe(policyRow);

    const guardWithNull = new LlmGatewayKeyGuard(
      makeApiKeys({ apiKey: KEY }) as never,
      makePolicy(null) as never,
    );
    const ctx2 = ctxWith("Bearer acf_abc123");
    await expect(guardWithNull.canActivate(ctx2)).resolves.toBe(true);
    expect(
      ctx2.switchToHttp().getRequest<Record<string, unknown>>().gatewayPolicy,
    ).toBeNull();
  });
});
