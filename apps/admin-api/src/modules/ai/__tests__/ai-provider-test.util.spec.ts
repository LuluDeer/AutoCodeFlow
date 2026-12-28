import { AppError } from "../../../common/errors/app-error";
import {
  classifyAiTestError,
  formatTestPreview,
  routeReasonToErrorCode,
} from "../ai-provider-test.util";
import type { ToolCall } from "../ai.service";

describe("模型连通性预览", () => {
  const calls: ToolCall[] = ["ping", "echo"].map((name) => ({
    id: name,
    type: "function",
    function: { name, arguments: '{"private":"hidden"}' },
  }));

  it("优先展示脱敏正文，空正文仅列工具名，不展示参数或推理", () => {
    expect(formatTestPreview(" OK\n Bearer demo ", calls, "推理")).toBe(
      "OK Bearer [REDACTED]",
    );
    expect(formatTestPreview("\t", calls, "推理")).toBe(
      "模型触发工具调用：ping、echo",
    );
  });

  it("无工具时回退到非空推理；所有字段为空则无预览", () => {
    expect(formatTestPreview("", [], " a\n b ")).toBe("a b");
    expect(formatTestPreview("", [], "  ")).toBeNull();
    expect(formatTestPreview("")).toBeNull();
  });

  it("超过 240 字才追加省略号", () => {
    const limit = "文".repeat(240);
    expect(formatTestPreview(limit)).toBe(limit);
    expect(formatTestPreview(`${limit}尾`)).toBe(`${limit}…`);
  });
});

describe("模型连通性诊断", () => {
  it.each<[Parameters<typeof routeReasonToErrorCode>[0], string]>([
    ["disabled", "AI_ROUTE_DISABLED"],
    ["unknown_provider", "AI_ROUTE_UNKNOWN_PROVIDER"],
    ["provider_disabled", "AI_ROUTE_PROVIDER_DISABLED"],
    ["provider_denied", "AI_ROUTE_PROVIDER_DENIED"],
    ["capability_missing", "AI_ROUTE_CAPABILITY_MISSING"],
    ["missing_key", "AI_ROUTE_MISSING_KEY"],
    ["invalid_config", "AI_ROUTE_INVALID_CONFIG"],
  ])("路由失败 %s 返回稳定诊断码", (reason, code) => {
    expect(routeReasonToErrorCode(reason)).toBe(code);
  });

  it("优先保留业务错误码并脱敏；缺少可用文案时给出配置提示", () => {
    const err = new AppError("AI_FALLBACK_INVALID_PROVIDER", {
      provider: "demo",
    });
    expect(classifyAiTestError(err)).toEqual({
      errorCode: err.errorCode,
      message: err.message,
    });
    const policy = { errorCode: "AI_DENIED", response: { status: 403 } };
    expect(
      classifyAiTestError({ ...policy, message: "拒绝 Bearer demo" }),
    ).toEqual({
      errorCode: "AI_DENIED",
      message: "拒绝 Bearer [REDACTED]",
    });
    expect(classifyAiTestError(policy).message).toBe("模型配置校验未通过");
  });

  it.each<[number, string, unknown, string]>([
    [401, "AI_HTTP_401_UNAUTHORIZED", "Bearer demo", "Bearer [REDACTED]"],
    [403, "AI_HTTP_403_FORBIDDEN", { error: "权限不足" }, "权限不足"],
    [
      404,
      "AI_HTTP_404_NOT_FOUND",
      { error: { message: "模型不存在" }, message: "忽略" },
      "模型不存在",
    ],
    [
      429,
      "AI_HTTP_429_RATE_LIMITED",
      { error: { message: " " }, message: "配额耗尽" },
      "配额耗尽",
    ],
    [422, "AI_HTTP_4XX", { message: " ", detail: "参数无效" }, "参数无效"],
    [500, "AI_HTTP_5XX", { detail: 5 }, "timeout"],
    [503, "AI_HTTP_5XX", "错".repeat(201), `${"错".repeat(200)}…`],
  ])(
    "HTTP %i 优先采用上游详情，否则采用请求错误",
    (status, errorCode, data, detail) => {
      const result = classifyAiTestError({
        message: "timeout",
        response: { status, data },
      });
      expect(result.errorCode).toBe(errorCode);
      expect(result.message).toContain(`（HTTP ${status}）：${detail}`);
    },
  );

  it.each<[number, string]>([
    [401, "请检查密钥是否有效"],
    [403, "请检查账号权限或模型配额"],
    [404, "请检查基础地址与模型名称"],
    [429, "请稍后重试"],
  ])("HTTP %i 无详情时提供针对性建议", (status, hint) => {
    const result = classifyAiTestError({ response: { status }, message: "" });
    expect(result.message).toContain(`（HTTP ${status}），${hint}`);
  });

  it.each(["ETIMEDOUT", "ECONNABORTED"])("%s 带上请求超时预算", (code) => {
    expect(classifyAiTestError({ code, message: "" }, 1500)).toEqual({
      errorCode: "AI_TIMEOUT",
      message: "请求超时（超时上限 1500ms）",
    });
  });

  it("错误文案也可识别超时，未提供预算时不虚构时长", () => {
    expect(classifyAiTestError(new Error("Timeout\nexpired"))).toEqual({
      errorCode: "AI_TIMEOUT",
      message: "请求超时：Timeout expired",
    });
  });

  it.each([
    "ECONNREFUSED",
    "ENOTFOUND",
    "EHOSTUNREACH",
    "ECONNRESET",
    "ERR_NETWORK",
  ])("%s 属于网络错误，保留原因而不回显凭据", (code) => {
    expect(classifyAiTestError({ code, message: "Bearer demo" })).toEqual({
      errorCode: "AI_NETWORK_ERROR",
      message: `网络连接失败（${code}）：Bearer [REDACTED]`,
    });
  });

  it("非标准异常走通用失败，空消息不追加冒号", () => {
    expect(classifyAiTestError("上游中断")).toEqual({
      errorCode: "AI_REQUEST_FAILED",
      message: "调用失败：上游中断",
    });
    expect(classifyAiTestError("").message).toBe("调用失败");
    expect(
      classifyAiTestError({ code: "ENOTFOUND", message: "" }).message,
    ).toBe("网络连接失败（ENOTFOUND）");
  });
});
