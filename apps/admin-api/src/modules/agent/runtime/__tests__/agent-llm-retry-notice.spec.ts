/**
 * C5（Wave 32）· LLM 重试可见：受控前缀的**拼装 ⇄ 解析**与失败分类矩阵。
 *
 * 缺口：`callLlmWithRetry` 把分类重试做全了（次数/退避/墙钟截止），但副作用只有
 * 一个指标和一行日志；失败落库只有 `[模型调用失败] ${msg}`——没有次数、没有分类，
 * 「试过 3 次都 502」与「401 密钥失效」在员工侧落成同一句话，而两者的运维动作
 * 完全相反（等一等 vs 改配置）。
 *
 * 本 spec 钉住四件事（全部是**纯函数级**，不碰 DB/网络）：
 *  ① 形状逐字：`[模型调用失败·attempt=3/3·kind=rate_limit] <原文>`，且拼装/解析
 *     互为逆运算（受控词表 9 类逐类往返）；
 *  ② **只解析这一个前缀**：旧格式 `[模型调用失败] …`、正文中间出现同名短语、
 *     前缀后缺分隔空格、令牌超长、attempt 超界 —— 一律 `null`，绝不「尽力猜」；
 *  ③ 词表漂移可见：写入侧遇到不属于词表的 kind 收敛为 `unknown`；读取侧遇到
 *     词表外的令牌 `kindRecognized=false` 并保留 `rawKind`（不静默当成已知类）；
 *  ④ 分类器：状态码优先（429/401/5xx/400 上下文超长/408）→ 错误码 → 窄文案；
 *     主动中止归 `canceled`，其余归 `unknown`（不猜）。
 *
 * 断言层级：**单测 / 内存替身**。它证明的是「前缀这一份契约自洽」，不证明 runner
 * 在真实故障里一定写到 step 里（那由 `agent-runtime.service.spec.ts` 的端到端
 * 用例与第 3 级真进程验证）。
 */
import {
  AUTO_RESUME_STEP_HEAD,
  LLM_FAILURE_KINDS,
  LLM_FAILURE_STEP_HEAD,
  buildAutoResumeStepContent,
  buildLlmFailureStepContent,
  createLlmAttemptBox,
  describeLlmErrorKind,
  isLlmFailureKind,
  parseAutoResumeStepContent,
  parseLlmFailureStepContent,
  type LlmFailureKind,
} from "../agent-llm-retry";

/** 状态码错误（axios/Nest 两种形状都覆盖：`response.status` 与 `status`）。 */
function httpError(status: number, message = ""): Error {
  return Object.assign(new Error(message || `http ${status}`), {
    response: { status },
  });
}

describe("C5 · 失败步骤前缀：拼装与解析同源", () => {
  it("形状逐字（客户端镜像以这串字面量为准）", () => {
    const content = buildLlmFailureStepContent({
      attempt: 3,
      maxAttempts: 3,
      kind: "rate_limit",
      detail: "429 rate limit exceeded",
    });
    expect(content).toBe(
      "[模型调用失败·attempt=3/3·kind=rate_limit] 429 rate limit exceeded",
    );
    expect(LLM_FAILURE_STEP_HEAD).toBe("[模型调用失败");
  });

  it("受控词表 9 类逐类往返（build ⇒ parse 逐字段相等）", () => {
    for (const kind of LLM_FAILURE_KINDS) {
      const content = buildLlmFailureStepContent({
        attempt: 2,
        maxAttempts: 3,
        kind,
        detail: `kind=${kind} 的原文`,
      });
      const parsed = parseLlmFailureStepContent(content);
      expect(parsed).not.toBeNull();
      expect(parsed).toMatchObject({
        attempt: 2,
        maxAttempts: 3,
        kind,
        rawKind: kind,
        kindRecognized: true,
        detail: `kind=${kind} 的原文`,
      });
    }
  });

  it("attempt 缺席的形态可解析且**不**伪造 1/1（流式路径没有重试循环）", () => {
    const content = buildLlmFailureStepContent({
      attempt: null,
      maxAttempts: 3,
      kind: "unknown",
      detail: "boom",
    });
    expect(content).toBe("[模型调用失败·kind=unknown] boom");
    expect(parseLlmFailureStepContent(content)).toMatchObject({
      attempt: null,
      maxAttempts: null,
      kind: "unknown",
      detail: "boom",
    });
  });

  it("detail 为空 ⇒ 前缀结尾不留悬空空格，解析回空串", () => {
    const content = buildLlmFailureStepContent({
      attempt: 1,
      maxAttempts: 1,
      kind: "auth",
      detail: "",
    });
    expect(content).toBe("[模型调用失败·attempt=1/1·kind=auth]");
    expect(parseLlmFailureStepContent(content)?.detail).toBe("");
  });

  it("detail 含换行/多行不被截断（正文是自由文本，前缀才是受控的）", () => {
    const detail = "第一行\n第二行\t带制表";
    const content = buildLlmFailureStepContent({
      attempt: 3,
      maxAttempts: 3,
      kind: "server",
      detail,
    });
    expect(parseLlmFailureStepContent(content)?.detail).toBe(detail);
  });

  it("幂等：parse(build(x)) 后再 build(parse(...)) 得到同一串", () => {
    const first = buildLlmFailureStepContent({
      attempt: 3,
      maxAttempts: 3,
      kind: "timeout",
      detail: "ETIMEDOUT",
    });
    const parsed = parseLlmFailureStepContent(first);
    expect(parsed).not.toBeNull();
    const again = buildLlmFailureStepContent({
      attempt: parsed?.attempt ?? null,
      maxAttempts: parsed?.maxAttempts ?? null,
      kind: parsed?.kind ?? "unknown",
      detail: parsed?.detail ?? "",
    });
    expect(again).toBe(first);
  });
});

describe("C5 · 只解析这一个受控前缀（畸形/自由文本一律 null）", () => {
  const NOT_A_NOTICE: Array<[string, unknown]> = [
    ["旧格式（无 attempt/kind 段）", "[模型调用失败] 401 invalid api key"],
    ["前缀后缺分隔空格", "[模型调用失败·attempt=3/3·kind=auth]no-space"],
    ["前缀出现在正文中间", "用户说：[模型调用失败·kind=auth] x"],
    ["缺右方括号", "[模型调用失败·attempt=3/3·kind=auth x"],
    [
      "attempt 超界（4 位以上）",
      "[模型调用失败·attempt=1000/1000·kind=auth] x",
    ],
    ["attempt=0（尝试次数从 1 起）", "[模型调用失败·attempt=0/3·kind=auth] x"],
    ["attempt 只有一段", "[模型调用失败·attempt=3·kind=auth] x"],
    ["kind 缺失", "[模型调用失败·attempt=3/3] x"],
    ["kind 含大写/中文", "[模型调用失败·kind=RateLimit] x"],
    ["kind 令牌超长（33+）", `[模型调用失败·kind=${"a".repeat(33)}] x`],
    ["自造前缀", "[模型调用成功·kind=auth] x"],
    ["纯自由文本提到失败", "模型调用失败，请重试"],
    ["空串", ""],
    ["null", null],
    ["数字", 42],
  ];

  it.each(NOT_A_NOTICE)("%s ⇒ null", (_label, content) => {
    expect(parseLlmFailureStepContent(content)).toBeNull();
  });

  it("未知 kind 令牌**仍可解析**，但标记为未识别并保留原令牌（词表漂移可见）", () => {
    const parsed = parseLlmFailureStepContent(
      "[模型调用失败·attempt=2/3·kind=quota_exhausted] 配额没了",
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe("unknown");
    expect(parsed?.rawKind).toBe("quota_exhausted");
    expect(parsed?.kindRecognized).toBe(false);
    expect(parsed?.detail).toBe("配额没了");
  });

  it("超长正文（10k 字符）照常解析，detail 不截断（客户端自己控渲染）", () => {
    const long = "x".repeat(10_000);
    const parsed = parseLlmFailureStepContent(
      buildLlmFailureStepContent({
        attempt: 3,
        maxAttempts: 3,
        kind: "server",
        detail: long,
      }),
    );
    expect(parsed?.detail).toHaveLength(10_000);
    expect(parsed?.kind).toBe("server");
  });

  it("写入侧遇到词表外的 kind ⇒ 收敛为 unknown（正文里不出现未登记令牌）", () => {
    const content = buildLlmFailureStepContent({
      attempt: 1,
      maxAttempts: 3,
      kind: "RateLimit", // 大小写/拼写漂移
      detail: "x",
    });
    expect(content).toBe("[模型调用失败·attempt=1/3·kind=unknown] x");
  });

  it("写入侧 attempt 非法（NaN/负数/超界）⇒ 整段缺席，而不是写假次数", () => {
    for (const attempt of [Number.NaN, -1, 0, 1000]) {
      const content = buildLlmFailureStepContent({
        attempt,
        maxAttempts: 3,
        kind: "auth",
        detail: "x",
      });
      expect(content).toBe("[模型调用失败·kind=auth] x");
    }
  });

  it("isLlmFailureKind 只认词表内的字符串", () => {
    expect(isLlmFailureKind("server")).toBe(true);
    expect(isLlmFailureKind("Server")).toBe(false);
    expect(isLlmFailureKind(undefined)).toBe(false);
    expect(isLlmFailureKind(1)).toBe(false);
  });
});

describe("C5 · 自动续跑步骤前缀", () => {
  it("形状逐字（含「上次错因」，让这一行自足）", () => {
    const content = buildAutoResumeStepContent({
      delayMs: 60_000,
      retryNumber: 1,
      previousKind: "rate_limit",
    });
    expect(content).toBe("[自动续跑] 60s 后第 1 次重试（上次：rate_limit）");
    expect(AUTO_RESUME_STEP_HEAD).toBe("[自动续跑] ");
  });

  it("build ⇒ parse 往返（延迟按秒取整、次数/错因逐字段相等）", () => {
    const content = buildAutoResumeStepContent({
      delayMs: 60_000,
      retryNumber: 1,
      previousKind: "server",
    });
    expect(parseAutoResumeStepContent(content)).toMatchObject({
      delaySeconds: 60,
      retryNumber: 1,
      previousKind: "server",
      rawPreviousKind: "server",
      kindRecognized: true,
      detail: "",
    });
  });

  it("延迟取整与非法值：500ms→1s、0→0s、NaN→0s；次数非法回落 1", () => {
    expect(
      buildAutoResumeStepContent({
        delayMs: 500,
        retryNumber: 1,
        previousKind: "timeout",
      }),
    ).toBe("[自动续跑] 1s 后第 1 次重试（上次：timeout）");
    expect(
      buildAutoResumeStepContent({
        delayMs: 0,
        retryNumber: 1,
        previousKind: "timeout",
      }),
    ).toBe("[自动续跑] 0s 后第 1 次重试（上次：timeout）");
    expect(
      buildAutoResumeStepContent({
        delayMs: Number.NaN,
        retryNumber: 1,
        previousKind: "timeout",
      }),
    ).toBe("[自动续跑] 0s 后第 1 次重试（上次：timeout）");
    expect(
      buildAutoResumeStepContent({
        delayMs: 60_000,
        retryNumber: 0,
        previousKind: "timeout",
      }),
    ).toBe("[自动续跑] 60s 后第 1 次重试（上次：timeout）");
  });

  it("词表外错因收敛为 unknown；读取侧保留原令牌", () => {
    expect(
      buildAutoResumeStepContent({
        delayMs: 60_000,
        retryNumber: 1,
        previousKind: "限流",
      }),
    ).toBe("[自动续跑] 60s 后第 1 次重试（上次：unknown）");
    const parsed = parseAutoResumeStepContent(
      "[自动续跑] 60s 后第 1 次重试（上次：quota）",
    );
    expect(parsed?.previousKind).toBe("unknown");
    expect(parsed?.rawPreviousKind).toBe("quota");
    expect(parsed?.kindRecognized).toBe(false);
  });

  it.each([
    ["旧文案（无错因）", "[自动续跑] 60s 后第 1 次重试"],
    ["自由文本提到自动续跑", "系统会在 60 秒后自动续跑"],
    ["次数超界", "[自动续跑] 60s 后第 100000 次重试（上次：auth）"],
    ["缺右括号", "[自动续跑] 60s 后第 1 次重试（上次：auth"],
    ["大写错因", "[自动续跑] 60s 后第 1 次重试（上次：Auth）"],
    ["null", null],
  ])("畸形：%s ⇒ null", (_label, content) => {
    expect(parseAutoResumeStepContent(content)).toBeNull();
  });
});

describe("C5 · 失败分类矩阵（状态码 → 错误码 → 窄文案）", () => {
  const cases: Array<[string, unknown, LlmFailureKind]> = [
    ["429 限流", httpError(429, "rate limit exceeded"), "rate_limit"],
    ["401 鉴权", httpError(401, "invalid api key"), "auth"],
    ["403 鉴权", httpError(403, "forbidden"), "auth"],
    ["502 上游", httpError(502, "bad gateway"), "server"],
    ["503 上游", httpError(503, "service unavailable"), "server"],
    ["408 超时", httpError(408, "request timeout"), "timeout"],
    [
      "400 + 上下文超长",
      httpError(400, "maximum context length is 32768 tokens"),
      "context_length",
    ],
    ["400 参数错", httpError(400, "max_tokens must be <= 500"), "bad_request"],
    [
      "422 参数错",
      httpError(422, "tools[0].parameters is invalid"),
      "bad_request",
    ],
    [
      "无状态码 + ETIMEDOUT",
      Object.assign(new Error("socket"), { code: "ETIMEDOUT" }),
      "timeout",
    ],
    [
      "无状态码 + ECONNRESET",
      Object.assign(new Error("socket"), { code: "ECONNRESET" }),
      "network",
    ],
    ["无状态码 + 限流文案", new Error("Too Many Requests"), "rate_limit"],
    [
      "无状态码 + 上下文超长文案",
      new Error("context_length_exceeded"),
      "context_length",
    ],
    ["无状态码 + 鉴权文案", new Error("invalid_api_key supplied"), "auth"],
    ["无状态码 + 超时文案", new Error("request timed out"), "timeout"],
    ["无状态码 + 网关文案", new Error("bad gateway"), "server"],
    [
      "主动中止",
      Object.assign(new Error("aborted"), { name: "AbortError" }),
      "canceled",
    ],
    [
      "axios 取消",
      Object.assign(new Error("canceled"), { name: "CanceledError" }),
      "canceled",
    ],
    ["空值", null, "unknown"],
    ["一句无关错误", new Error("something odd"), "unknown"],
    ["裸数字不算鉴权/超时", new Error("max_tokens must be <= 500"), "unknown"],
  ];

  it.each(cases)("%s ⇒ %s", (_label, err, expected) => {
    expect(describeLlmErrorKind(err)).toBe(expected);
  });

  it("同一份错误永远得到同一个结论（顺序固定，不依赖 Map 迭代）", () => {
    const err = httpError(429, "rate limit exceeded");
    const first = describeLlmErrorKind(err);
    for (let i = 0; i < 5; i += 1)
      expect(describeLlmErrorKind(err)).toBe(first);
  });

  it("attempt 盒子初始为 null，写入后按「这次调用」隔离", () => {
    const a = createLlmAttemptBox();
    const b = createLlmAttemptBox();
    expect(a.info).toBeNull();
    expect(b.info).toBeNull();
    a.info = {
      attempt: 3,
      maxAttempts: 3,
      giveUp: "exhausted",
      kind: "server",
    };
    expect(b.info).toBeNull();
  });
});
