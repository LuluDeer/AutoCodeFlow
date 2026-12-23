/**
 * A2A 鉴权守卫单测（四段判定：形态 / 有效性 / 能力词 / 版本）。
 *
 * 这里钉的是**分流**而不是「返回 403」：401（凭据无效）与 403（凭据有效但缺词）
 * 必须可区分——文档 §5.5 把它当对外承诺。
 */
import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";

import { A2aAuthGuard } from "../a2a-auth.guard";
import { A2A_PRINCIPAL_REQUEST_KEY, type A2aPrincipal } from "../a2a-auth.util";
import type { ApiKeysService } from "../../api-keys/api-keys.service";

function contextOf(headers: Record<string, string>): {
  ctx: ExecutionContext;
  req: Record<string, unknown>;
} {
  const req: Record<string, unknown> = {
    headers,
    method: "POST",
    ip: "127.0.0.1",
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
  } as unknown as ExecutionContext;
  return { ctx, req };
}

function reflectorOf(word: string | undefined): Reflector {
  return {
    getAllAndOverride: () => word,
  } as unknown as Reflector;
}

function apiKeysOf(result: {
  apiKey: Record<string, unknown> | null;
}): ApiKeysService {
  return {
    authenticate: async () => result,
  } as unknown as ApiKeysService;
}

const VALID_ROW = {
  id: 5,
  userId: 42,
  keyPrefix: "acf_aaaa",
  scope: "readonly",
  scopes: "a2a:task:create a2a:task:read",
  principalKind: "user",
  agentRef: null,
};

describe("a2a-auth.guard", () => {
  it("非 acf_ 凭据（JWT / 空）⇒ 401 API_KEY_INVALID", async () => {
    const guard = new A2aAuthGuard(
      apiKeysOf({ apiKey: VALID_ROW }),
      reflectorOf("a2a:task:create"),
    );
    const { ctx } = contextOf({ authorization: "Bearer eyJhbGciOi.jwt.token" });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      errorCode: "API_KEY_INVALID",
    });
  });

  it("key 查不到（吊销/过期/未知）⇒ 401（统一，不留枚举口）", async () => {
    const guard = new A2aAuthGuard(
      apiKeysOf({ apiKey: null }),
      reflectorOf("a2a:task:create"),
    );
    const { ctx } = contextOf({ authorization: "Bearer acf_deadbeef" });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      errorCode: "API_KEY_INVALID",
    });
  });

  it("装配缺席 ⇒ fail-closed 401（绝不放过未认证请求）", async () => {
    const guard = new A2aAuthGuard(undefined, reflectorOf("a2a:task:create"));
    const { ctx } = contextOf({ authorization: "Bearer acf_deadbeef" });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      errorCode: "API_KEY_INVALID",
    });
  });

  it("凭据有效但缺能力词 ⇒ 403 API_KEY_SCOPE_DENIED（与 401 可区分）", async () => {
    const guard = new A2aAuthGuard(
      apiKeysOf({ apiKey: VALID_ROW }),
      reflectorOf("a2a:task:cancel"),
    );
    const { ctx } = contextOf({ authorization: "Bearer acf_aaaa" });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      errorCode: "API_KEY_SCOPE_DENIED",
    });
  });

  it("路由未声明所需词 ⇒ fail-closed 403（漏注解不能变成越权面）", async () => {
    const guard = new A2aAuthGuard(
      apiKeysOf({ apiKey: VALID_ROW }),
      reflectorOf(undefined),
    );
    const { ctx } = contextOf({ authorization: "Bearer acf_aaaa" });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      errorCode: "API_KEY_SCOPE_DENIED",
    });
  });

  it("词齐全 ⇒ 放行并把主体挂到 request（scope 三档不参与判定）", async () => {
    const guard = new A2aAuthGuard(
      apiKeysOf({ apiKey: VALID_ROW }),
      reflectorOf("a2a:task:create"),
    );
    const { ctx, req } = contextOf({ authorization: "Bearer acf_aaaa" });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    const principal = req[A2A_PRINCIPAL_REQUEST_KEY] as A2aPrincipal;
    expect(principal).toEqual({
      apiKeyId: 5,
      userId: 42,
      keyPrefix: "acf_aaaa",
      scope: "readonly",
      words: ["a2a:task:create", "a2a:task:read"],
      principalKind: "user",
      agentRef: null,
    });
  });

  it("版本头不认识 ⇒ 400（在业务逻辑之前拒绝）", async () => {
    const guard = new A2aAuthGuard(
      apiKeysOf({ apiKey: VALID_ROW }),
      reflectorOf("a2a:task:create"),
    );
    const { ctx } = contextOf({
      authorization: "Bearer acf_aaaa",
      "a2a-version": "7",
    });
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      errorCode: "A2A_UNSUPPORTED_PROTOCOL_VERSION",
    });
  });
});
