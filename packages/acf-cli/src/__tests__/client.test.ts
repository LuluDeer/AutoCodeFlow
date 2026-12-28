/**
 * Unit tests for the CLI HTTP client: envelope unwrapping, method/path
 * plumbing (via a mocked axios instance) and readable error formatting
 * that distinguishes 401 from 403. BUG-13 adds the 401 single-flight
 * refresh self-heal (access token expired → /auth/refresh → replay once).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { axiosInstance, requestInterceptors, responseInterceptors, tokenState } =
  vi.hoisted(() => ({
    axiosInstance: {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    },
    requestInterceptors: { use: vi.fn() },
    responseInterceptors: { use: vi.fn() },
    tokenState: {
      access: "test-token",
      refresh: "",
      apiKey: "",
      storeOriginMatched: true,
      ephemeralAccess: "",
      ephemeralRefresh: "",
    },
  }));

vi.mock("axios", () => ({
  default: {
    create: vi.fn(() => ({
      ...axiosInstance,
      interceptors: {
        request: requestInterceptors,
        response: responseInterceptors,
      },
    })),
    post: vi.fn(),
    isAxiosError: (e: unknown) =>
      !!e &&
      typeof e === "object" &&
      (e as { isAxiosError?: boolean }).isAxiosError === true,
  },
}));

vi.mock("../config.js", () => ({
  getApiUrl: () => "http://localhost:3105",
  getApiKey: () => tokenState.apiKey,
  getToken: () => {
    if (process.env.ACF_TOKEN) {
      return tokenState.ephemeralAccess || process.env.ACF_TOKEN;
    }
    return tokenState.storeOriginMatched ? tokenState.access : "";
  },
  getRefreshToken: () => {
    if (process.env.ACF_TOKEN || process.env.ACF_REFRESH_TOKEN) {
      return tokenState.ephemeralRefresh || process.env.ACF_REFRESH_TOKEN || "";
    }
    return tokenState.storeOriginMatched ? tokenState.refresh : "";
  },
  isEnvTokenAuth: () => Boolean(process.env.ACF_TOKEN),
  isStoreOriginMatched: () => tokenState.storeOriginMatched,
  setEphemeralAuth: (a: string, r?: string) => {
    tokenState.ephemeralAccess = a;
    if (r) tokenState.ephemeralRefresh = r;
  },
  resetEphemeralAuth: () => {
    tokenState.ephemeralAccess = "";
    tokenState.ephemeralRefresh = "";
  },
  setToken: (t: string) => {
    tokenState.access = t;
  },
  setRefreshToken: (t: string) => {
    tokenState.refresh = t;
  },
  clearAuth: () => {
    tokenState.access = "";
    tokenState.refresh = "";
  },
}));

import axios from "axios";
import {
  get,
  getRaw,
  normalizeApiBase,
  post,
  put,
  patch,
  del,
  unwrap,
  resetClient,
  formatApiError,
  classifyApiError,
  ANALYZE_TIMEOUT_MS,
} from "../client.js";
import contract from "../../../contract-fixtures/contract.json" with { type: "json" };

const envelope = (data: unknown) => ({
  data: { code: 0, message: "success", data },
});

beforeEach(() => {
  delete process.env.ACF_TOKEN;
  delete process.env.ACF_REFRESH_TOKEN;
  delete process.env.ACF_API_URL;
  resetClient();
  vi.clearAllMocks();
  tokenState.access = "test-token";
  tokenState.refresh = "";
  tokenState.apiKey = "";
  tokenState.storeOriginMatched = true;
  tokenState.ephemeralAccess = "";
  tokenState.ephemeralRefresh = "";
  vi.mocked(axios.post).mockClear();
});

/** 创建 client（注册拦截器）并取出 response onRejected 回调 */
function getOnRejected(): (err: unknown) => Promise<unknown> {
  axiosInstance.get.mockResolvedValueOnce(envelope(null));
  // mock 就位后再触发 client 创建；probe 请求自消化（唯一注册的 resolved 值）
  void get("/__probe__", {}).catch(() => undefined);
  const onRejected = responseInterceptors.use.mock.calls.at(-1)?.[1];
  expect(typeof onRejected).toBe("function");
  return onRejected as (err: unknown) => Promise<unknown>;
}

// ---------------------------------------------------------------------------
// classifyApiError（本轮 UX 统一）：退出码分类在 client 层做一次。
// 401→auth(3)、无 response→network(4)、其余 HTTP→server(1)、非 axios→unknown(1)。
// 判据与 formatApiError 同源（axios 形状），此处钉的是分类本身而非文案。
// ---------------------------------------------------------------------------
describe("classifyApiError", () => {
  it("401 → auth（凭据失效，须重新 acf login）", () => {
    expect(classifyApiError({ isAxiosError: true, response: { status: 401 } })).toBe("auth");
  });

  it("无 response（连接拒绝 / DNS / 超时）→ network", () => {
    expect(classifyApiError({ isAxiosError: true })).toBe("network");
  });

  it.each([400, 403, 404, 409, 429, 500])("HTTP %i → server", (status) => {
    expect(classifyApiError({ isAxiosError: true, response: { status } })).toBe("server");
  });

  it("非 axios 错误 → unknown（本地文件 IO / JSON 解析等）", () => {
    expect(classifyApiError(new Error("local"))).toBe("unknown");
    expect(classifyApiError("string error")).toBe("unknown");
  });
});

describe("unwrap", () => {
  it("strips the { code, message, data } envelope", () => {
    expect(unwrap({ code: 0, message: "ok", data: { a: 1 } })).toEqual({
      a: 1,
    });
  });

  it("unwraps code 0 too — 0 is a valid numeric code (full-shape entity edge)", () => {
    expect(unwrap({ code: 0, message: "y", data: "x", extra: 1 })).toBe("x");
  });

  it("strips an envelope that carries only a numeric code (message optional)", () => {
    expect(unwrap({ code: 200, data: { a: 1 } })).toEqual({ a: 1 });
  });

  it("returns an entity with data+message but no numeric code unchanged (WIKI-OPT-4)", () => {
    // 旧判据 data+(code|message) 会把这种实体误解包截断成 data 值；
    // 收紧后 message 不再作为判据，实体原样透传（回归锁）。
    const entity = { data: { id: "e1" }, message: "x" };
    expect(unwrap(entity)).toEqual(entity);
  });

  it("does not treat a non-numeric code as an envelope", () => {
    // typeof code !== 'number'（如字符串 "200"）→ 不满足信封判据，原样返回。
    const entity = { data: "x", code: "200" };
    expect(unwrap(entity)).toEqual(entity);
  });

  it("passes through non-envelope payloads", () => {
    const raw = { data: "x", extra: true };
    expect(unwrap(raw)).toEqual(raw);
    // WIKI-OPT-4: an entity carrying BOTH data and message but no numeric
    // code is no longer mistaken for an envelope — returned as-is instead of
    // being truncated to its data value (the old heuristic edge).
    const entity = { data: "x", message: "y", extra: 1 };
    expect(unwrap(entity)).toEqual(entity);
    expect(unwrap("plain")).toBe("plain");
  });

  it("maps envelope data:null to null", () => {
    expect(unwrap({ code: 0, message: "ok", data: null })).toBeNull();
  });
});

describe("client methods (mocked axios)", () => {
  function getOnFulfilled(): (cfg: { headers?: Record<string, string> }) => unknown {
    axiosInstance.get.mockResolvedValueOnce(envelope(null));
    void get("/__probe__", {}).catch(() => undefined);
    const onFulfilled = requestInterceptors.use.mock.calls.at(-1)?.[0];
    expect(typeof onFulfilled).toBe("function");
    return onFulfilled as (cfg: { headers?: Record<string, string> }) => unknown;
  }

  it("injects the current Authorization token on every request", () => {
    const onFulfilled = getOnFulfilled();

    tokenState.access = "first-token";
    expect(onFulfilled({ headers: { Existing: "1" } })).toMatchObject({
      headers: { Existing: "1", Authorization: "Bearer first-token" },
    });

    tokenState.access = "rotated-token";
    expect(onFulfilled({ headers: {} })).toMatchObject({
      headers: { Authorization: "Bearer rotated-token" },
    });
  });

  it("getRaw returns bytes and headers without unwrapping", async () => {
    const payload = new Uint8Array([1, 2, 3]).buffer;
    axiosInstance.get.mockResolvedValueOnce({
      data: payload,
      headers: { "x-sha256": "deadbeef" },
    });
    const res = await getRaw("/artifacts/exec-1/report.csv");
    expect(res.data).toEqual(new Uint8Array([1, 2, 3]));
    expect(res.headers["x-sha256"]).toBe("deadbeef");
  });

  it("prefers ACF_API_KEY over the JWT token on every request", () => {
    const onFulfilled = getOnFulfilled();
    tokenState.access = "jwt-token";
    tokenState.apiKey = "acf_deadbeef";

    expect(onFulfilled({ headers: {} })).toMatchObject({
      headers: { Authorization: "Bearer acf_deadbeef" },
    });
  });

  it("does not inject Authorization when no token is configured", () => {
    const onFulfilled = getOnFulfilled();
    tokenState.access = "";

    expect(onFulfilled({ headers: { Existing: "1" } })).toEqual({
      headers: { Existing: "1" },
    });
  });

  it("get passes path and params through", async () => {
    axiosInstance.get.mockResolvedValueOnce(envelope({ list: [], total: 0 }));
    const result = await get<{ list: unknown[]; total: number }>("/tasks", {
      page: 1,
      pageSize: 20,
    });
    expect(axiosInstance.get).toHaveBeenCalledWith("/tasks", {
      params: { page: 1, pageSize: 20 },
    });
    expect(result).toEqual({ list: [], total: 0 });
  });

  it("post sends the body and unwraps the envelope", async () => {
    axiosInstance.post.mockResolvedValueOnce(envelope({ id: "a1" }));
    const result = await post<{ id: string }>("/tasks", { name: "n" });
    expect(axiosInstance.post).toHaveBeenCalledWith(
      "/tasks",
      { name: "n" },
      { timeout: undefined },
    );
    expect(result).toEqual({ id: "a1" });
  });

  it("post forwards a per-call timeout override (NETOPT-6④)", async () => {
    axiosInstance.post.mockResolvedValueOnce(envelope({ aiAnalysis: "ok" }));
    await post("/tasks/t1/executions/e1/analyze", undefined, ANALYZE_TIMEOUT_MS);
    expect(axiosInstance.post).toHaveBeenCalledWith(
      "/tasks/t1/executions/e1/analyze",
      undefined,
      { timeout: ANALYZE_TIMEOUT_MS },
    );
  });

  it("put sends the body (application update uses PUT)", async () => {
    axiosInstance.put.mockResolvedValueOnce(envelope({ id: "a1" }));
    const result = await put<{ id: string }>("/applications/a1", {
      version: "2.0.0",
    });
    expect(axiosInstance.put).toHaveBeenCalledWith("/applications/a1", {
      version: "2.0.0",
    });
    expect(result).toEqual({ id: "a1" });
  });

  it("patch sends the body", async () => {
    axiosInstance.patch.mockResolvedValueOnce(envelope({ id: "t1" }));
    await patch("/tasks/t1", { cronExpression: "* * * * *" });
    expect(axiosInstance.patch).toHaveBeenCalledWith("/tasks/t1", {
      cronExpression: "* * * * *",
    });
  });

  it("del sends the path", async () => {
    axiosInstance.delete.mockResolvedValueOnce(envelope(undefined));
    await del("/tasks/t1");
    // 无 params 时显式传 undefined：axios 的 config 形参恒在（del 现支持查询串）。
    expect(axiosInstance.delete).toHaveBeenCalledWith("/tasks/t1", {
      params: undefined,
    });
  });

  it("del 支持 params（查询串交给 axios 序列化，不在路径字面量里拼 ?）", async () => {
    // 为什么要有这条：consumer-routes 守卫按 `?` 切分路径字面量，
    // `del(`/x/${id}${c ? '?f=true' : ''}`)` 会被截断成非法路由而在 CI 报错。
    axiosInstance.delete.mockResolvedValueOnce(envelope({ ok: true }));
    await del("/mutex-groups/g1", { force: "true" });
    expect(axiosInstance.delete).toHaveBeenCalledWith("/mutex-groups/g1", {
      params: { force: "true" },
    });
  });
});

// ---------------------------------------------------------------------------
// BUG-13: 401 单飞刷新自愈
// ---------------------------------------------------------------------------

function axiosError(
  status?: number,
  data?: unknown,
  message = "Request failed",
  config?: unknown,
) {
  return {
    isAxiosError: true,
    message,
    ...(status !== undefined ? { response: { status, data } } : {}),
    ...(config !== undefined ? { config } : {}),
  };
}

describe("401 refresh self-heal (BUG-13)", () => {
  const retriable401 = () =>
    axiosError(
      401,
      { message: "jwt expired" },
      "Request failed with status code 401",
      {
        url: "/tasks",
        headers: { Authorization: "Bearer test-token" },
      },
    );

  it("on 401 with a stored refresh token: refreshes once and replays the request", async () => {
    const onRejected = getOnRejected();
    tokenState.refresh = "refresh-token";

    (axios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      envelope({ accessToken: "new-access", refreshToken: "new-refresh" }),
    );
    axiosInstance.request.mockResolvedValueOnce(envelope({ ok: true }));

    const result = (await onRejected(retriable401())) as { data: unknown };

    // 单飞刷新：POST {normalizeApiBase(base)}/auth/refresh，双 token 均换发入库
    //
    // P1-4 回归：admin-api 有全局 `api` 前缀，refresh 端点必须打到
    // `.../api/auth/refresh`。此前这里固定的是**缺 /api** 的 URL——正是
    // 「每次令牌过期都 404 → clearAuth() → 用户被迫重新登录」的现场。
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post).toHaveBeenCalledWith(
      "http://localhost:3105/api/auth/refresh",
      { refreshToken: "refresh-token" },
      expect.objectContaining({ timeout: 10_000 }),
    );
    expect(tokenState.access).toBe("new-access");
    expect(tokenState.refresh).toBe("new-refresh");
    // 原请求经 instance.request 重放（request 拦截器会重写 Authorization）
    expect(axiosInstance.request).toHaveBeenCalledTimes(1);
    expect(axiosInstance.request.mock.calls[0][0]).toMatchObject({
      url: "/tasks",
    });
    expect(result).toEqual(envelope({ ok: true }));
  });

  it("refresh failure wipes local credentials and rethrows (no replay)", async () => {
    const onRejected = getOnRejected();
    tokenState.refresh = "stale-refresh";

    (axios.post as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("401 on refresh"),
    );

    await expect(onRejected(retriable401())).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(tokenState.access).toBe("");
    expect(tokenState.refresh).toBe("");
    expect(axiosInstance.request).not.toHaveBeenCalled();
  });

  it("with an API key: never calls /auth/refresh on 401", async () => {
    tokenState.apiKey = "acf_revoked";
    const onRejected = getOnRejected();

    await expect(onRejected(retriable401())).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(vi.mocked(axios.post)).not.toHaveBeenCalled();
  });

  it("without a stored refresh token: fails fast without calling /auth/refresh", async () => {
    const onRejected = getOnRejected();

    await expect(onRejected(retriable401())).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(axiosInstance.request).not.toHaveBeenCalled();
  });

  it("does not refresh for /auth/* paths (login failure is not token expiry)", async () => {
    const onRejected = getOnRejected();
    tokenState.refresh = "refresh-token";

    const err = axiosError(401, { message: "Invalid credentials" }, "401", {
      url: "/auth/login",
      headers: {},
    });
    await expect(onRejected(err)).rejects.toBeTruthy();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("concurrent 401s share a single refresh flight, each replays", async () => {
    const onRejected = getOnRejected();
    tokenState.refresh = "refresh-token";

    (axios.post as ReturnType<typeof vi.fn>).mockResolvedValue(
      envelope({ accessToken: "new-access", refreshToken: "new-refresh" }),
    );
    axiosInstance.request.mockResolvedValue(envelope({ ok: true }));

    const errA = axiosError(401, undefined, "401", {
      url: "/tasks",
      headers: {},
    });
    const errB = axiosError(401, undefined, "401", {
      url: "/executors",
      headers: {},
    });
    await Promise.all([onRejected(errA), onRejected(errB)]);

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axiosInstance.request).toHaveBeenCalledTimes(2);
  });

  it("non-401 errors are rethrown untouched (DR-06: no business retry)", async () => {
    const onRejected = getOnRejected();
    tokenState.refresh = "refresh-token";

    const err = axiosError(500, { message: "boom" }, "500", {
      url: "/tasks",
      headers: {},
    });
    await expect(onRejected(err)).rejects.toBe(err);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("P1 #4: ACF_TOKEN without ACF_REFRESH_TOKEN skips 401 refresh and NEVER wipes disk store", async () => {
    process.env.ACF_TOKEN = "one-shot-jwt";
    tokenState.access = "disk-jwt";
    tokenState.refresh = "disk-refresh";
    const onRejected = getOnRejected();

    await expect(onRejected(retriable401())).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(tokenState.access).toBe("disk-jwt");
    expect(tokenState.refresh).toBe("disk-refresh");
  });

  it("P1 #4: mismatched API origin skips 401 refresh and NEVER wipes disk store", async () => {
    tokenState.access = "disk-jwt";
    tokenState.refresh = "disk-refresh";
    tokenState.storeOriginMatched = false;
    const onRejected = getOnRejected();

    await expect(onRejected(retriable401())).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(tokenState.access).toBe("disk-jwt");
    expect(tokenState.refresh).toBe("disk-refresh");
  });

  it("P1 #4: ACF_TOKEN + ACF_REFRESH_TOKEN refreshes in memory without polluting disk store and prefers fresh token on retry", async () => {
    process.env.ACF_TOKEN = "stale-env-jwt";
    process.env.ACF_REFRESH_TOKEN = "env-refresh-1";
    tokenState.access = "disk-jwt";
    tokenState.refresh = "disk-refresh";

    axiosInstance.get.mockResolvedValueOnce(envelope(null));
    void get("/__probe__", {}).catch(() => undefined);
    const onFulfilled = requestInterceptors.use.mock.calls.at(-1)?.[0] as (
      cfg: { headers?: Record<string, string> },
    ) => { headers: Record<string, string> };
    const onRejected = responseInterceptors.use.mock.calls.at(-1)?.[1] as (
      err: unknown,
    ) => Promise<unknown>;

    (axios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      envelope({ accessToken: "fresh-env-jwt", refreshToken: "env-refresh-2" }),
    );
    axiosInstance.request.mockImplementationOnce(async (cfg: { headers?: Record<string, string> }) => {
      // Simulate axios running the request interceptor on replay
      const stamped = onFulfilled({ ...cfg, headers: { ...cfg.headers } });
      expect(stamped.headers.Authorization).toBe("Bearer fresh-env-jwt");
      return envelope({ ok: true });
    });

    const res = await onRejected(retriable401());
    expect(res).toEqual(envelope({ ok: true }));
    expect(axios.post).toHaveBeenCalledWith(
      "http://localhost:3105/api/auth/refresh",
      { refreshToken: "env-refresh-1" },
      expect.objectContaining({ timeout: 10_000 }),
    );
    // Disk store remains completely untouched
    expect(tokenState.access).toBe("disk-jwt");
    expect(tokenState.refresh).toBe("disk-refresh");
  });
});

describe("formatApiError", () => {
  it("401 → tells the user to log in", () => {
    const msg = formatApiError(axiosError(401, { message: "Unauthorized" }));
    expect(msg).toContain("401");
    expect(msg).toContain("acf login");
  });

  it("401 without detail still gets a readable hint", () => {
    const msg = formatApiError(axiosError(401));
    expect(msg).toContain("Unauthorized");
    expect(msg).toContain("acf login");
  });

  it("403 → distinguishes permission problem from bad token", () => {
    const msg = formatApiError(
      axiosError(403, { message: "Forbidden resource" }),
    );
    expect(msg).toContain("403");
    expect(msg).toContain("Forbidden");
    expect(msg).not.toContain("acf login");
  });

  it("403 default hint mentions the ADMIN role requirement", () => {
    const msg = formatApiError(axiosError(403));
    expect(msg).toContain("ADMIN");
  });

  it("400 surfaces the backend message", () => {
    const msg = formatApiError(
      axiosError(400, { message: "property name should not exist" }),
    );
    expect(msg).toContain("400");
    expect(msg).toContain("property name should not exist");
  });

  it("400 joins class-validator message arrays", () => {
    const msg = formatApiError(
      axiosError(400, {
        message: ["name must be a string", "version should not be empty"],
      }),
    );
    expect(msg).toContain("name must be a string; version should not be empty");
  });

  it("404 / 409 get their own labels", () => {
    expect(
      formatApiError(axiosError(404, { message: "Task not found" })),
    ).toContain("not found");
    expect(
      formatApiError(axiosError(409, { message: "already exists" })),
    ).toContain("Conflict");
  });

  it("other statuses keep the backend detail", () => {
    const msg = formatApiError(axiosError(500, { message: "boom" }));
    expect(msg).toContain("500");
    expect(msg).toContain("boom");
  });

  it("network errors mention the API URL", () => {
    const msg = formatApiError(
      axiosError(undefined, undefined, "getaddrinfo ENOTFOUND"),
    );
    expect(msg).toContain("Network error");
    expect(msg).toContain("http://localhost:3105");
  });

  it("non-axios errors pass their message through", () => {
    expect(formatApiError(new Error("plain failure"))).toBe("plain failure");
    expect(formatApiError("raw string")).toBe("raw string");
  });
});

// ---------------------------------------------------------------------------
// QA-07 共享契约向量（packages/contract-fixtures/contract.json 单一事实源）
// ---------------------------------------------------------------------------
describe("contract-fixtures (QA-07 shared vectors)", () => {
  it("envelope vectors unwrap to the documented payload", () => {
    for (const [name, v] of Object.entries(contract.envelope)) {
      expect(unwrap((v as any).raw), `envelope.${name}`).toEqual(
        (v as any).unwrapped,
      );
    }
  });

  it("passthrough vectors are returned unchanged", () => {
    for (const [name, v] of Object.entries(contract.passthrough)) {
      expect(unwrap((v as any).raw), `passthrough.${name}`).toEqual(
        (v as any).unwrapped,
      );
    }
  });

  it("knownHeuristicEdge behaves exactly as documented", () => {
    expect(unwrap(contract.knownHeuristicEdge.raw)).toEqual(
      contract.knownHeuristicEdge.unwrapped,
    );
  });

  it("knownDivergence: cli tightened to numeric-code unwrap — data+message without code is preserved (aligns with mcp/node/py)", () => {
    // WIKI-OPT-4：cli 弃用 fixture 记录的 data+(code|message) 宽松判据
    //（cli_mcp_unwrapped 描述的是旧行为），改为数值 code 判据——该向量
    // 原样保留，与 mcp/node/py 语义一致。fixture 为 append-only 共享契约，
    // 故用其 node_py 向量断言 cli 的新行为。
    expect(unwrap(contract.knownDivergence.raw)).toEqual(
      contract.knownDivergence.node_py_unwrapped_preserved,
    );
  });

  it("error-body vectors yield the documented detail via detailFromData semantics", () => {
    // detailFromData 未导出——经由 formatApiError 的可见行为断言同一提取顺序
    //（status 从向量 statusCode/errorBody 语境取，而非固定 400）。
    for (const v of contract.errorBody) {
      const status =
        (v.raw as { statusCode?: number; code?: number }).statusCode ??
        (v.raw as { code?: number }).code ??
        400;
      const msg = formatApiError(axiosError(status, v.raw));
      if (v.detail) expect(msg).toContain(v.detail);
      else expect(msg).not.toMatch(/undefined/);
    }
  });
});

// ── TOTP-PTY-smoke（2026-10-07）抓出的 P1 修复钉：baseUrl 双形态归一 ──────
// admin-api 全局 `api` 前缀 + CLI 默认 URL 不带 /api → 开箱即用 100% 404。
// normalizeApiBase 缺尾段补 /api，已带原样（对齐 node-sdk 归一先例）。
describe("normalizeApiBase (P1: default URL 404 against standard deployments)", () => {
  it.each([
    ["http://localhost:3105", "http://localhost:3105/api"],
    ["http://localhost:3105/", "http://localhost:3105/api"],
    ["http://localhost:3105///", "http://localhost:3105/api"],
    ["http://localhost:3105/api", "http://localhost:3105/api"],
    ["http://localhost:3105/api/", "http://localhost:3105/api"],
    ["https://acf.example.com", "https://acf.example.com/api"],
    ["https://acf.example.com/api", "https://acf.example.com/api"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeApiBase(input)).toBe(expected);
  });
});
